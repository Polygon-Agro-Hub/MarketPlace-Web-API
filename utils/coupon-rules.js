// utils/coupon-rules.js  - the single place for coupon rules
const { collectionofficer } = require("../startup/database");
const { getLocalDateString, formatDay } = require("./coupon-date");

const BUSINESS_TZ = "Asia/Colombo";
const MAX_COUPONS = 5;
const MAX_USES_MESSAGE = "The coupon has already reached its maximum number of uses.";

class CouponError extends Error {
  constructor(message, code = "COUPON_UNAVAILABLE") {
    super(message);
    this.name = "CouponError";
    this.code = code;
    this.isCouponError = true;
  }
}

const runQuery = (queryable, sql, params = []) =>
  new Promise((resolve, reject) => {
    queryable.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isFree = (type) => type === "Free Delivery" || type === "Free Delivary";
const normalizeType = (type) => (isFree(type) ? "Free Delivery" : type);
const money = (n) =>
  Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// couponCodes is the new field; couponCode covers old payloads / pending sessions
const readCouponCodes = ({ couponCodes, couponCode }) =>
  (couponCodes?.length ? couponCodes : [couponCode])
    .map((c) => String(c || "").trim().toUpperCase())
    .filter(Boolean);

// Old orders only have processorders.couponId, new ones also have ordercoupon rows
const USED = `
  (SELECT id AS processOrderId, couponId FROM processorders WHERE couponId = ?
   UNION
   SELECT orderId, couponId FROM ordercoupon WHERE couponId = ?)`;

const getUsage = async (queryable, couponId, userId) => {
  const rows = await runQuery(
    queryable,
    `SELECT COUNT(*) AS totalUsed,
            COALESCE(SUM(u.id = ? OR u.email = me.email), 0) AS userUsed
       FROM ${USED} used
       JOIN processorders po ON po.id = used.processOrderId
       JOIN orders o ON o.id = po.orderId
       JOIN marketplaceusers u ON u.id = o.userId
       LEFT JOIN marketplaceusers me ON me.id = ?`,
    [userId, couponId, couponId, userId]
  );
  return { totalUsed: Number(rows[0].totalUsed), userUsed: Number(rows[0].userUsed) };
};

const evaluateCoupons = async (
  queryable,
  { couponCodes, userId, deliveryMethod, hasPackages, cartTotals, lock = false }
) => {
  const codes = readCouponCodes({ couponCodes });
  if (!codes.length) throw new CouponError("Enter a coupon code.");
  if (new Set(codes).size !== codes.length) throw new CouponError("This code is already applied.");
  if (codes.length > MAX_COUPONS) {
    throw new CouponError(`You can apply up to ${MAX_COUPONS} codes.`);
  }

  // Lock every row in id order first, so two orders can't deadlock or share a voucher
  if (lock) {
    await runQuery(queryable, "SELECT id FROM coupon WHERE code IN (?) ORDER BY id FOR UPDATE", [codes]);
  }

  const applied = [];
  let total = 0;
  let packageOnlyTotal = 0;

  for (const code of codes) {
    const fail = (message, errorCode) => {
      throw new CouponError(message, errorCode);
    };
    const [c] = await runQuery(
      queryable,
      `SELECT *, DATE_FORMAT(startDate, '%Y-%m-%d') AS startDay,
                 DATE_FORMAT(endDate,   '%Y-%m-%d') AS endDay
         FROM coupon WHERE code = ? LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
      [code]
    );
    if (!c) fail("Coupon not found.", "COUPON_NOT_FOUND");
    if (c.status === "Disabled") fail("This coupon isn't available right now.", "COUPON_DISABLED");

    // Stacking rules
    if (applied.length && applied[0].category !== "Selling") {
      fail("Only one code is allowed. Apply a paid voucher first to add more.", "COUPON_NOT_STACKABLE");
    }
    if (c.category === "Promos" && applied.some((a) => a.category === "Promos")) {
      fail("Only one promo is allowed per order.", "PROMO_LIMIT");
    }

    const free = isFree(c.type);
    if (free) {
      if (String(deliveryMethod || "").toLowerCase() === "pickup") {
        fail("Delivery-free coupons cannot be applied to In-store Pickup orders.", "COUPON_NOT_FOR_PICKUP");
      }
      if (applied.some((a) => isFree(a.type))) fail("Free delivery is already applied.", "COUPON_NOT_STACKABLE");
    }

    const today = getLocalDateString(BUSINESS_TZ);
    if (c.startDay && today < c.startDay) {
      fail(`This coupon will be valid from ${formatDay(c.startDay)}`, "COUPON_NOT_STARTED");
    }
    if (c.endDay && today > c.endDay) {
      fail(`This coupon has expired on ${formatDay(c.endDay)}`, "COUPON_EXPIRED");
    }

    const packageOnly = c.applicatedTo === "Package Only";
    if (packageOnly && !hasPackages) {
      fail("Valid only for orders containing at least one package.", "COUPON_PACKAGE_ONLY");
    }

    const { totalUsed, userUsed } = await getUsage(queryable, c.id, userId);
    const usedCount = Number(c.usedCount) || 0;
    if (c.category === "Selling" && (usedCount > 0 || totalUsed > 0)) {
      fail("This voucher has already been used.", "VOUCHER_ALREADY_USED");
    }
    if (c.category === "Promos" && userUsed > 0) {
      fail("You have already used this promo coupon.", "PROMO_ALREADY_USED");
    }
    if (c.category === "Vouchers") {
      if (usedCount >= (Number(c.allowCount) || 0)) fail(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
      if (userUsed > 0) fail("You have already redeemed this voucher.", "VOUCHER_ALREADY_USED");
    }
    if (c.category === "Giveaway") {
      if (userUsed > 0) fail("You have already used this voucher.", "COUPON_GIVEAWAY_ALREADY_USED");
      if (usedCount > 0) fail(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
    }

    if (cartTotals && Number(c.checkLimit) === 1 && cartTotals.cartTotal < Number(c.priceLimit)) {
      fail(`This coupon is valid for minimum purchase of Rs. ${money(c.priceLimit)}`, "COUPON_MIN_PURCHASE");
    }

    let discount = 0;
    if (cartTotals) {
      const base = packageOnly ? cartTotals.packageTotal : cartTotals.cartTotal;
      if (c.type === "Percentage") discount = r2((base * (Number(c.percentage) || 0)) / 100);
      if (c.type === "Fixed Amount") discount = r2(Number(c.fixDiscount) || 0);

      // the COMBINED discount must stay below what it comes off
      total = r2(total + discount);
      if (packageOnly) packageOnlyTotal = r2(packageOnlyTotal + discount);
      if (discount > 0 && packageOnly && packageOnlyTotal >= cartTotals.packageTotal) {
        fail("Package total must be greater than the voucher value.", "PACKAGE_TOTAL_TOO_LOW");
      }
      if (discount > 0 && total >= cartTotals.cartTotal) {
        fail("Order total must be greater than the total discount.", "COUPON_EXCEEDS_TOTAL");
      }
    }

    applied.push({
      couponId: c.id,
      code,
      category: c.category,
      type: normalizeType(c.type),
      percentage: c.type === "Percentage" ? Number(c.percentage) || 0 : null,
      discount,
    });
  }

  // "main" = what goes into processorders.couponId / couponType
  const main = applied.find((a) => !isFree(a.type)) || applied[0];
  return {
    couponId: main.couponId,
    type: main.type,
    category: main.category,
    totalDiscount: total,
    freeDelivery: applied.some((a) => isFree(a.type)),
    coupons: applied,
  };
};

// The browser's couponValue must match what the server calculates
const assertCouponValue = (info, clientValue) => {
  if (Math.abs(info.totalDiscount - (Number(clientValue) || 0)) > 0.01) {
    throw new CouponError("Your discount has changed. Please re-apply your codes.", "COUPON_VALUE_CHANGED");
  }
};

const assertCouponsUsableDao = (params) => evaluateCoupons(collectionofficer, params);

// Call inside the order transaction. A rollback also undoes usedCount.
const reserveCouponsWithTransaction = async (connection, params) => {
  const info = await evaluateCoupons(connection, { ...params, lock: true });

  for (const c of info.coupons) {
    if (c.category === "Promos") continue;
    const limit = c.category === "Vouchers" ? "COALESCE(allowCount, 0)" : "1";
    const result = await runQuery(
      connection,
      `UPDATE coupon SET usedCount = COALESCE(usedCount, 0) + 1
        WHERE id = ? AND COALESCE(usedCount, 0) < ${limit}`,
      [c.couponId]
    );
    if (!result.affectedRows) throw new CouponError(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
  }
  return info;
};

const saveOrderCouponsWithTransaction = (connection, processOrderId, coupons) =>
  runQuery(connection, "INSERT INTO ordercoupon (orderId, couponId) VALUES ?", [
    coupons.map((c) => [processOrderId, c.couponId]),
  ]);

module.exports = {
  CouponError,
  readCouponCodes,
  assertCouponValue,
  assertCouponsUsableDao,
  reserveCouponsWithTransaction,
  saveOrderCouponsWithTransaction,
};