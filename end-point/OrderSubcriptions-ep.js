const CartDao = require("../dao/Cart-dao");
const ProductDao = require("../dao/Product-dao");
const PGdao = require("../dao/Paymentgateway-dao");
const UserDao = require("../dao/user-dao");
const SubscriptionDao = require("../dao/OrderSubcriptions-dao");
const paymentGatewayFactory = require("../services/payment/payment.factory");
const { getScheduleWindow, addDays } = require("../utils/sheduleGenarator");
const {
  createSubscriptionOrderSchema,
  initiateSubscriptionPaymentSchema,
} = require("../validations/OrderSubcriptions-validation");
const { collectionofficer } = require("../startup/database");

const SUBSCRIPTION_REFERENCE_PREFIX = "SUB_";
const SUBSCRIPTION_RETURN_PATH = "/package-subscription";

const PLAN_PRICE_COLUMN_BY_DELIVERIES = { 52: "annualPrice", 26: "halfYearPrice", 12: "quarterlyPrice" };

const DAY_CODE_TO_INDEX = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const sameAmount = (a, b) => Math.abs(round2(a) - round2(b)) <= 0.01;
const dayOfWeek = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay();

exports.isSubscriptionReference = (reference) =>
  typeof reference === "string" && reference.startsWith(SUBSCRIPTION_REFERENCE_PREFIX);

const getConnection = () =>
  new Promise((resolve, reject) =>
    collectionofficer.getConnection((err, conn) => (err ? reject(err) : resolve(conn)))
  );
const beginTx = (conn) =>
  new Promise((resolve, reject) => conn.beginTransaction((e) => (e ? reject(e) : resolve())));
const commitTx = (conn) =>
  new Promise((resolve, reject) => conn.commit((e) => (e ? reject(e) : resolve())));
const rollbackTx = (conn) => new Promise((resolve) => conn.rollback(() => resolve()));

class SubscriptionError extends Error {
  constructor(status, message, code = undefined, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.isSubscriptionError = true;
  }
}

const sendError = (res, err, fallbackMessage) => {
  if (err?.isSubscriptionError) {
    return res.status(err.status).json({
      status: false,
      code: err.code,
      message: err.message,
      details: err.details,
    });
  }
  console.error("[Subscription EP]", fallbackMessage, err);
  return res.status(500).json({ status: false, message: fallbackMessage });
};

const validateBody = (schema, body) => {
  const { error, value } = schema.validate(body, { abortEarly: false, stripUnknown: true });
  if (error) {
    throw new SubscriptionError(
      400,
      "Validation failed",
      "VALIDATION_FAILED",
      error.details.map((d) => d.message)
    );
  }
  return value;
};

const loadPackageContent = async (packageId) => {
  const [types, products] = await Promise.all([
    ProductDao.getPackageDetailsDao(packageId),
    ProductDao.getPackageMarketplaceItemsDao(packageId),
  ]);
  const productsByType = {};
  products.forEach((row) => {
    (productsByType[row.productTypeId] ||= []).push({
      id: row.marketplaceItemId,
      name: row.name,
      quantity: parseFloat(row.quantity) || 0,
      isEnable: row.isEnable,
    });
  });
  return types.map((t) => ({
    productTypeId: t.productTypeId,
    displayName: t.name,
    quantity: t.quantity,
    marketplaceItems: productsByType[t.productTypeId] || [],
  }));
};

const loadSubscriptionAddons = async (mainPackageId) => {
  const addons = await SubscriptionDao.getSubscriptionAddonsDao(mainPackageId);
  const ids = addons.map((a) => a.id);
  const [contents, savings] = await Promise.all([
    Promise.all(ids.map((id) => loadPackageContent(id))),
    SubscriptionDao.getPackagesSavingsDao(ids),
  ]);
  const savingsById = new Map(savings.map((s) => [s.packageId, round2(Number(s.savings) || 0)]));
  return addons.map((a, i) => ({
    id: a.id,
    displayName: a.displayName,
    image: a.image,
    description: a.description,
    packageFee: round2(Number(a.packageFee) || 0),
    savings: Math.max(savingsById.get(a.id) || 0, 0),
    items: contents[i],
  }));
};

const prepareSubscriptionOrder = async (userId, value) => {
  const {
    packageId, preferredDay, timeSlot, orderDates, lastSheduleDate, address,
    pricePerDelivery, grandTotal,
  } = value;

  const walletBalance = Number(await UserDao.getCreditBalanceByUserId(userId)) || 0;
  if (walletBalance < 0) {
    throw new SubscriptionError(
      403,
      "Please clear your negative Polygon Wallet balance before placing a new order.",
      "NEGATIVE_WALLET"
    );
  }

  const pkg = await SubscriptionDao.getSubscriptionPackageDao(packageId);
  if (!pkg) throw new SubscriptionError(404, "Package not found", "PACKAGE_NOT_FOUND");
  if (pkg.status !== "Enabled" || Number(pkg.isValid) !== 1) {
    throw new SubscriptionError(409, "This package is no longer available", "PACKAGE_UNAVAILABLE");
  }
  if (pkg.packageType !== "Recurring") {
    throw new SubscriptionError(400, "Only recurring packages can be subscribed to", "NOT_RECURRING");
  }

  const deliveries = orderDates.length;
  const packagePrice = round2(Number(pkg[PLAN_PRICE_COLUMN_BY_DELIVERIES[deliveries]]) || 0);
  if (packagePrice <= 0) {
    throw new SubscriptionError(400, "This subscription plan is not available for this package", "PLAN_UNAVAILABLE");
  }

  const addonIds = value.addonPackageIds || [];
  let addons = [];
  if (addonIds.length) {
    const available = await loadSubscriptionAddons(pkg.id);
    addons = addonIds.map((id) => {
      const addon = available.find((a) => a.id === id);
      if (!addon) {
        throw new SubscriptionError(409, "An add-on package is no longer available. Please review your order.", "ADDON_UNAVAILABLE", { addonPackageId: id });
      }
      const price = addon.packageFee;
      if (price <= 0) {
        throw new SubscriptionError(409, `${addon.displayName} is not available right now.`, "ADDON_UNAVAILABLE", { addonPackageId: id });
      }
      return { packageId: addon.id, displayName: addon.displayName, price };
    });
  }
  const addonPricePerDelivery = round2(addons.reduce((sum, a) => sum + a.price, 0));

  const orderPrice = round2(packagePrice + addonPricePerDelivery);
  const planTotal = round2(orderPrice * deliveries);

  if (!sameAmount(pricePerDelivery, packagePrice) || !sameAmount(grandTotal, planTotal)) {
    throw new SubscriptionError(409, "The package price has changed. Please review your order.", "PRICE_CHANGED", {
      pricePerDelivery: packagePrice,
      grandTotal: planTotal,
    });
  }

  const buyerType = await ProductDao.getUserBuyerTypeDao(userId);
  const window = getScheduleWindow([{ packageType: "Recurring" }], buyerType);
  const first = orderDates[0];

  let serverFirst = window.minDeliveryDate;
  while (dayOfWeek(serverFirst) !== DAY_CODE_TO_INDEX[preferredDay]) {
    serverFirst = addDays(serverFirst, 1);
  }

  const datesAreWeekly = orderDates.every(
    (d, i) => d === addDays(first, i * 7) && dayOfWeek(d) === DAY_CODE_TO_INDEX[preferredDay]
  );
  if (!datesAreWeekly) {
    throw new SubscriptionError(400, "Order dates must be weekly on the preferred day", "INVALID_SCHEDULE");
  }
  if (first < window.minDeliveryDate || first > addDays(serverFirst, 7)) {
    throw new SubscriptionError(
      400,
      `The first delivery must be on or after ${window.minDeliveryDate}. Please review your schedule.`,
      "INVALID_SCHEDULE",
      { minDeliveryDate: window.minDeliveryDate, firstPossibleDate: serverFirst }
    );
  }
  if (lastSheduleDate !== orderDates[deliveries - 1]) {
    throw new SubscriptionError(400, "lastSheduleDate must be the last order date", "INVALID_SCHEDULE");
  }

  const creditPaid = value.isCreditApplied ? round2(value.creditPaid) : 0;
  const moneyPaid = round2(planTotal - creditPaid);
  if (creditPaid > planTotal + 0.01) {
    throw new SubscriptionError(400, "creditPaid cannot exceed the grand total");
  }
  if (creditPaid > walletBalance + 0.01) {
    throw new SubscriptionError(400, "Insufficient credit balance", "INSUFFICIENT_CREDIT");
  }
  // Polygon Wallet pays the full subscription or nothing (no wallet + card split)
  if (creditPaid > 0 && !sameAmount(creditPaid, planTotal)) {
    throw new SubscriptionError(
      400,
      "The Polygon Wallet can only be used when it covers the full subscription amount.",
      "WALLET_PARTIAL_NOT_ALLOWED"
    );
  }
  if (value.moneyPaid && !sameAmount(value.moneyPaid, moneyPaid)) {
    throw new SubscriptionError(400, "creditPaid and moneyPaid must add up to the grand total");
  }

  const companycenterId = await SubscriptionDao.getCompanyCenterIdByCityDao(address.cityName);

  return {
    type: "SUBSCRIPTION",
    userId,
    packageId: pkg.id,
    packageName: pkg.displayName,
    preferredDay,
    timeSlot,
    orderDates,
    lastSheduleDate,
    deliveries,
    packagePrice,
    addons,
    orderPrice,
    grandTotal: planTotal,
    creditPaid,
    moneyPaid,
    companycenterId,
    earliestPossibleDate: window.earliestDate,
    address: {
      ...address,
      buildingType: String(address.buildingType).toLowerCase(),
      phoneCode1: address.phoneCode1 || "+94",
    },
  };
};

const placeSubscriptionOrder = async (prepared, paymentId = null) => {
  const {
    userId, packageId, preferredDay, timeSlot, orderDates, lastSheduleDate, deliveries,
    packagePrice, grandTotal, creditPaid, moneyPaid, companycenterId, address,
    earliestPossibleDate,
  } = prepared;
  const addons = prepared.addons || [];
  const orderPrice = round2(Number(prepared.orderPrice) || packagePrice);

  const isConfirmed = !!earliestPossibleDate && orderDates[0] === earliestPossibleDate ? 1 : 0;

  const connection = await getConnection();
  try {
    await beginTx(connection);

    if (paymentId) {
      const existing = await SubscriptionDao.findOrderByTransactionIdWithTransaction(connection, paymentId);
      if (existing) {
        await rollbackTx(connection);
        return { orderId: existing.orderId, invoiceNumber: existing.invNo, isConfirmed: existing.isConfirmed ? 1 : 0, newBalance: null };
      }
    }

    const orderId = await CartDao.createOrderWithTransaction(connection, {
      userId,
      orderApp: "Marketplace",
      delivaryMethod: "home",
      centerId: null,
      buildingType: address.buildingType,
      title: address.title,
      fullName: address.fullName,
      phonecode1: address.phoneCode1,
      phone1: address.phone1,
      phonecode2: address.phoneCode2 || null,
      phone2: address.phone2 || null,
      sheduleType: "Once a week",
      sheduleTime: timeSlot,
      validityPeriod: deliveries, // weeks
      selectedDays: JSON.stringify([preferredDay]),
      isPackage: 1,
      latitude: address.geoLatitude ?? null,
      longitude: address.geoLongitude ?? null,
      companycenterId: parseInt(companycenterId, 10) || null,
      isFinalizeImdt: 1, // pre-made package, finalized immediately
    });
    if (!orderId) throw new Error("Failed to create order");
    await SubscriptionDao.markOrderAsSubscriptionWithTransaction(connection, orderId);

    await CartDao.createOrderAddressWithTransaction(
      connection,
      orderId,
      {
        buildingNo: address.buildingNo || null,
        buildingName: address.buildingName || null,
        unitNo: address.flatNumber || null,
        floorNo: address.floorNumber || null,
        houseNo: address.houseNo || null,
        streetName: address.street,
        city: address.cityName,
        saveAs: address.saveAs || null,
      },
      address.buildingType
    );

    const orderCreditPaid = grandTotal > 0 ? round2(orderPrice * (creditPaid / grandTotal)) : 0;
    const orderMoneyPaid = round2(orderPrice - orderCreditPaid);

    const processOrder = await SubscriptionDao.createSubscriptionProcessOrderWithTransaction(connection, {
      orderId,
      transactionId: paymentId,
      amount: orderPrice,
      creditPaid: orderCreditPaid,
      moneyPaid: orderMoneyPaid,
      sheduleDate: orderDates[0],
      isConfirmed,
      total: orderPrice,
      fullTotal: orderPrice,
      deliveryCharge: 0,
    });

    await CartDao.saveOrderPackageWithTransaction(connection, processOrder.insertId, {
      packageId,
      qty: 1,
    });
    for (const addon of addons) {
      await CartDao.saveOrderPackageWithTransaction(connection, processOrder.insertId, {
        packageId: addon.packageId,
        qty: 1,
      });
    }

    const allocatedAmount = grandTotal;
    const usedallocated = isConfirmed ? round2(grandTotal - orderPrice) : grandTotal;
    const firstOrderUsed = usedallocated + 0.001 < allocatedAmount;

    const subscriptionId = await SubscriptionDao.createOrderSubscriptionWithTransaction(connection, {
      orderId,
      lastSheduleDate: `${lastSheduleDate} 00:00:00`,
      allSheduleDates: orderDates,
      allocatedAmount,
      usedallocated,
      packPrice: packagePrice,   // main package only
      allPackPrice: orderPrice,  // main + add-ons
      ordCount: orderDates.length,
      remainOrdCount: firstOrderUsed ? orderDates.length - 1 : orderDates.length,
    });

    const bonus = await CartDao.applyCreditLimitBonusIfEligible(connection, userId);
    const deduction = await CartDao.deductUserCreditWithTransaction(connection, userId, creditPaid);

    await commitTx(connection);

    console.log("[Subscription] Order placed", {
      orderId,
      processOrderId: processOrder.insertId,
      subscriptionId,
      isConfirmed,
      userId,
      packageId,
      deliveries,
      creditPaid,
      moneyPaid,
      paymentId,
      creditLimitBonusApplied: bonus?.applied,
    });

    CartDao.saveUserAddressIfNew(userId, address.buildingType, {
      saveAs: address.saveAs,
      title: address.title,
      fullName: address.fullName,
      phoneCode1: address.phoneCode1,
      phone1: address.phone1,
      phoneCode2: address.phoneCode2,
      phone2: address.phone2,
      longitude: address.geoLongitude,
      latitude: address.geoLatitude,
      houseNo: address.houseNo,
      streetName: address.street,
      city: address.cityName,
      buildingNo: address.buildingNo,
      buildingName: address.buildingName,
      unitNo: address.flatNumber,
      floorNo: address.floorNumber,
    }).catch((err) => console.warn("[Subscription] Could not save user address:", err.message));

    return {
      orderId,
      processOrderId: processOrder.insertId,
      invoiceNumber: processOrder.invNo,
      isConfirmed: processOrder.isConfirmed,
      subscriptionId,
      newBalance: deduction?.newBalance ?? null,
    };
  } catch (err) {
    await rollbackTx(connection);
    throw err;
  } finally {
    connection.release();
  }
};

const getUserId = (req) => req.user?.userId || req.user?.id;

exports.createSubscriptionOrder = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ status: false, message: "Unauthorized. Please log in." });

    const value = validateBody(createSubscriptionOrderSchema, req.body);
    const prepared = await prepareSubscriptionOrder(userId, value);

    if (prepared.moneyPaid > 0) {
      throw new SubscriptionError(
        400,
        "The Polygon Wallet does not cover the full amount. Please pay the rest by card.",
        "CARD_PAYMENT_REQUIRED"
      );
    }

    const result = await placeSubscriptionOrder(prepared, null);
    return res.status(201).json({
      status: true,
      message: "Subscription created successfully",
      data: result,
    });
  } catch (err) {
    if (err?.message === "Insufficient credit balance") {
      return res.status(400).json({ status: false, code: "INSUFFICIENT_CREDIT", message: err.message });
    }
    return sendError(res, err, "Failed to create the subscription");
  }
};

exports.initiateSubscriptionPayment = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ status: false, message: "Unauthorized. Please log in." });

    const value = validateBody(initiateSubscriptionPaymentSchema, req.body);
    const prepared = await prepareSubscriptionOrder(userId, value);

    if (prepared.moneyPaid <= 0) {
      throw new SubscriptionError(
        400,
        "Amount payable by card is zero. Please place the order with your Polygon Wallet.",
        "WALLET_ONLY"
      );
    }

    const strategy = paymentGatewayFactory.getGateway("payments_lk");
    const userProfile = (await PGdao.getUserProfile(userId)) || {};
    const reference = `${SUBSCRIPTION_REFERENCE_PREFIX}${userId}_${Date.now()}`;
    const description = `Polygon Subscription #${reference}`;
    const payload = { ...prepared, reference };

    if (value.useSavedCard) {
      const card = userProfile.email ? await strategy.findActiveCard(userProfile.email) : null;
      if (!card) {
        throw new SubscriptionError(409, "No saved card found. Please pay with another card.", "NO_SAVED_CARD");
      }
      if (card.expiry?.month && card.expiry?.year) {
        const y = card.expiry.year < 100 ? 2000 + card.expiry.year : card.expiry.year;
        const now = new Date();
        if (y < now.getFullYear() || (y === now.getFullYear() && card.expiry.month < now.getMonth() + 1)) {
          throw new SubscriptionError(409, "Your saved card has expired. Please pay with another card.", "CARD_EXPIRED");
        }
      }

      await PGdao.savePendingCheckout(reference, userId, 0, payload, prepared.moneyPaid, null);

      let payment;
      try {
        payment = await strategy.chargeSavedCard({
          cardId: card.id,
          amount: prepared.moneyPaid,
          description,
          reference,
        });
      } catch (chargeErr) {
        console.error("[Subscription EP] Saved card charge failed:", { reference, reason: chargeErr?.reason });
        await PGdao.updatePendingCheckoutStatus(reference, "FAILED");
        const permanent = chargeErr?.reason === "card_not_reusable";
        return res.status(permanent ? 409 : 502).json({
          status: false,
          code: permanent ? "CARD_NOT_USABLE" : "CHARGE_FAILED",
          message: permanent
            ? "Your saved card can no longer be used. Please pay with another card."
            : "Could not charge your saved card. Please try again or use another card.",
        });
      }

      if (payment?.id) await PGdao.setPendingSessionId(reference, `PAY:${payment.id}`);

      return res.status(200).json({
        status: true,
        message: "Saved card charge started",
        data: { reference, amount: prepared.moneyPaid, currency: "LKR", mode: "saved_card" },
      });
    }

    const origin = (
      req.get("origin") ||
      (req.get("referer") ? new URL(req.get("referer")).origin : null) ||
      process.env.FRONTEND_URL ||
      "https://dev.polygon.lk"
    ).replace(/\/$/, "");
    const returnUrl = (status) =>
      `${origin}${SUBSCRIPTION_RETURN_PATH}?reference=${encodeURIComponent(reference)}&status=${status}`;

    let session;
    try {
      session = await strategy.initiatePayment({
        amount: prepared.moneyPaid,
        reference,
        description,
        customer: {
          firstName: userProfile.firstName || "Customer",
          lastName: userProfile.lastName || "",
          email: userProfile.email || "customer@govimart.lk",
          phone: prepared.address.phone1 || userProfile.phoneNumber || "",
        },
        origin,
        successUrl: returnUrl("success"),
        cancelUrl: returnUrl("cancel"),
        saveCard: Boolean(userProfile.email),
      });
    } catch (gatewayErr) {
      console.error("[Subscription EP] Gateway initiate failed:", gatewayErr);
      return res.status(502).json({ status: false, message: "Failed to initialize payment session. Please try again." });
    }

    await PGdao.savePendingCheckout(reference, userId, 0, payload, prepared.moneyPaid, session.sessionId);

    return res.status(200).json({
      status: true,
      message: "Payment session initialized successfully",
      data: {
        checkoutUrl: session.checkoutUrl,
        sessionId: session.sessionId,
        reference,
        amount: session.amount,
        currency: session.currency,
      },
    });
  } catch (err) {
    return sendError(res, err, "Failed to initiate the subscription payment");
  }
};

const fulfillPaidSubscription = async (pendingSession, paymentId) => {
  const result = await placeSubscriptionOrder(pendingSession.payload, paymentId);
  await PGdao.updatePendingCheckoutStatus(pendingSession.reference, "COMPLETED", result.orderId);
  return result;
};

const NON_RETRYABLE_ERRORS = ["Insufficient credit balance"];

exports.handleSubscriptionWebhookEvent = async (event) => {
  const { reference } = event;

  if (!event.isPaid) {
    if (event.eventType === "payment.failed" || event.eventType === "checkout.expired") {
      await PGdao.updatePendingCheckoutStatus(
        reference,
        event.eventType === "checkout.expired" ? "EXPIRED" : "FAILED"
      );
    }
    return { statusCode: 200, body: { received: true } };
  }

  const pendingSession = await PGdao.getPendingCheckout(reference);
  if (!pendingSession) {
    console.warn(`[Subscription Webhook] No pending session for ${reference}`);
    return { statusCode: 200, body: { received: true, note: "Session reference not found" } };
  }
  if (pendingSession.status === "COMPLETED") {
    return { statusCode: 200, body: { received: true, alreadyFulfilled: true } };
  }

  if (typeof event.amount === "number" && !sameAmount(event.amount, pendingSession.amount)) {
    console.error(
      `[Subscription Webhook] MANUAL REVIEW: amount mismatch for ${reference}: expected ${pendingSession.amount}, got ${event.amount}`
    );
    await PGdao.updatePendingCheckoutStatus(reference, "NEEDS_REVIEW");
    return { statusCode: 200, body: { received: true, needsReview: true } };
  }

  const claimed = await PGdao.claimPendingCheckout(reference);
  if (!claimed) {
    return { statusCode: 200, body: { received: true, alreadyProcessing: true } };
  }

  try {
    const result = await fulfillPaidSubscription(pendingSession, event.paymentId);
    console.log(`[Subscription Webhook] Order #${result.orderId} placed for ${reference}`);
    return { statusCode: 200, body: { received: true } };
  } catch (placeErr) {
    if (NON_RETRYABLE_ERRORS.includes(placeErr.message)) {
      console.error(
        `[Subscription Webhook] MANUAL REVIEW / REFUND: paid but could not place ${reference}: ${placeErr.message}`
      );
      await PGdao.updatePendingCheckoutStatus(reference, "NEEDS_REVIEW");
      return { statusCode: 200, body: { received: true, needsReview: true } };
    }

    console.error(`[Subscription Webhook] Failed to place order for ${reference}:`, placeErr);
    try { await PGdao.updatePendingCheckoutStatus(reference, "PENDING"); } catch (e) { }
    return { statusCode: 500, body: { error: "Failed to finalise subscription" }, retry: true };
  }
};

exports.getSubscriptionOrderStatus = async (req, res) => {
  try {
    const userId = getUserId(req);
    const { reference } = req.params;

    if (!exports.isSubscriptionReference(reference)) {
      return res.status(400).json({ status: false, message: "Invalid subscription reference" });
    }

    const pendingSession = await PGdao.getPendingCheckout(reference);
    if (!pendingSession) {
      return res.status(404).json({ status: false, message: "Checkout session not found" });
    }
    if (String(pendingSession.userId) !== String(userId)) {
      return res.status(403).json({ status: false, message: "Unauthorized: This session does not belong to your account" });
    }

    const completed = (orderId, extra = {}) =>
      res.status(200).json({ status: true, isCompleted: true, orderId, amount: pendingSession.amount, ...extra });
    const notCompleted = (sessionStatus) =>
      res.status(200).json({ status: true, isCompleted: false, sessionStatus });

    if (pendingSession.status === "COMPLETED" && pendingSession.orderId) {
      const summary = await SubscriptionDao.getSubscriptionOrderSummaryDao(pendingSession.orderId);
      return completed(pendingSession.orderId, {
        invoiceNumber: summary?.invoiceNumber || null,
        isConfirmed: summary?.isConfirmed ? 1 : 0,
      });
    }
    if (pendingSession.status !== "PENDING") return notCompleted(pendingSession.status);

    const strategy = paymentGatewayFactory.getGateway("payments_lk");
    const isSavedCardSession = String(pendingSession.sessionId || "").startsWith("PAY:");
    let claimed = false;

    try {
      let paymentId = null;

      if (isSavedCardSession) {
        const payment = await strategy.retrievePayment(pendingSession.sessionId.slice(4));
        if (payment?.status === "failed" || payment?.status === "canceled") {
          await PGdao.updatePendingCheckoutStatus(reference, "FAILED");
          return notCompleted("FAILED");
        }
        if (payment?.status === "succeeded") paymentId = payment.id;
      } else {
        const checkoutId = req.query.checkout || req.query.checkoutId || pendingSession.sessionId;
        const checkout = checkoutId ? await strategy.retrieveCheckout(checkoutId) : null;
        if (checkout && (checkout.status === "completed" || checkout.payment?.status === "succeeded")) {
          paymentId = checkout.payment?.id || checkout.paymentId || null;
        }
      }

      if (paymentId) {
        claimed = await PGdao.claimPendingCheckout(reference);
        if (claimed) {
          const result = await fulfillPaidSubscription(pendingSession, paymentId);
          return completed(result.orderId, {
            invoiceNumber: result.invoiceNumber,
            isConfirmed: result.isConfirmed,
            newBalance: result.newBalance,
          });
        }
      }
    } catch (syncErr) {
      console.error("[Subscription Status] Could not sync with Payments.lk:", syncErr);
      if (claimed) {
        const status = NON_RETRYABLE_ERRORS.includes(syncErr.message) ? "NEEDS_REVIEW" : "PENDING";
        try { await PGdao.updatePendingCheckoutStatus(reference, status); } catch (e) { }
        if (status === "NEEDS_REVIEW") return notCompleted("NEEDS_REVIEW");
      }
    }

    return notCompleted(pendingSession.status);
  } catch (err) {
    return sendError(res, err, "Failed to retrieve the subscription status");
  }
};

exports.getSubscriptionPackageContent = async (req, res) => {
  try {
    const packageId = parseInt(req.params.packageId, 10);
    if (!packageId || packageId <= 0) {
      return res.status(400).json({ status: false, message: "Invalid package id" });
    }
    return res.status(200).json({ status: true, data: await loadPackageContent(packageId) });
  } catch (err) {
    return sendError(res, err, "Failed to load the package content");
  }
};

exports.getSubscriptionAddons = async (req, res) => {
  try {
    const mainPackageId = parseInt(req.params.packageId, 10);
    if (!mainPackageId || mainPackageId <= 0) {
      return res.status(400).json({ status: false, message: "Invalid package id" });
    }
    const addons = await loadSubscriptionAddons(mainPackageId);
    return res.status(200).json({ status: true, data: addons });
  } catch (err) {
    return sendError(res, err, "Failed to load add-on packages");
  }
};

exports.getSubscriptionScheduleInfo = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ status: false, message: "Unauthorized. Please log in." });

    const buyerType = await ProductDao.getUserBuyerTypeDao(userId);
    const window = getScheduleWindow([{ packageType: "Recurring" }], buyerType);
    const dayCode = Object.keys(DAY_CODE_TO_INDEX).find(
      (code) => DAY_CODE_TO_INDEX[code] === dayOfWeek(window.minDeliveryDate)
    );

    return res.status(200).json({
      status: true,
      message: "Subscription schedule info retrieved successfully",
      data: {
        isAfterCutoff: window.isAfterCutoff,
        gapDays: window.gapDays,
        earliestDate: window.earliestDate,      
        minDeliveryDate: window.minDeliveryDate, 
        minDeliveryDay: dayCode,                
        note: `A ${window.gapDays}-day gap is required to ensure that fresh products are prepared and packed according to your requirements.`,
      },
    });
  } catch (err) {
    return sendError(res, err, "Failed to load the schedule info");
  }
};
