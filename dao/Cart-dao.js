const {
  plantcare,
  collectionofficer,
  dash,
} = require("../startup/database");

const QRCode = require('qrcode');
const uploadFileToS3 = require('../middlewares/s3upload');
const { getLocalDateString, formatDay } = require("../utils/coupon-date");
const BUSINESS_TZ = "Asia/Colombo";

exports.getTrueCart = (userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
    SELECT * 
    FROM retailcart 
    WHERE userId = ?`;
    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results);
      }
    });
  });
};

// Getting the cart by user ID
exports.getCartByUserId = async (userId) => {
  const [rows] = await collectionofficer.promise().query('SELECT * FROM retailcart WHERE userId = ?', [userId]);
  return rows[0]; // Assuming there is only one cart per user
};

// Getting additional items in the cart
exports.getAdditionalItems = async (cartId) => {
  const [rows] = await collectionofficer.promise().query(`
    SELECT rai.*, 
      mi.displayName,
      cv.image,
      CASE 
        WHEN rai.unit = 'g' THEN rai.qty * mi.discount / 1000
        ELSE rai.qty * mi.discount
      END AS totalDiscount, 
      CASE 
        WHEN rai.unit = 'g' THEN rai.qty * mi.normalPrice / 1000
        ELSE rai.qty * mi.normalPrice
      END AS totalPrice
    FROM retailadditionalitems rai
    JOIN marketplaceitems mi ON mi.id = rai.productId
    JOIN plant_care.cropvariety cv ON cv.id = mi.varietyId
    WHERE rai.cartId = ?`, [cartId]);

  return rows;
};

// Getting package items in the cart
exports.getPackageItems = async (cartId) => {
  const [rows] = await collectionofficer.promise().query('SELECT * FROM retailpackageitems WHERE cartId = ?', [cartId]);
  return rows;
};

// Getting package details for a specific package
exports.getPackageDetails = async (packageId) => {
  const [rows] = await collectionofficer.promise().query(`
    SELECT pd.*,
    mi.displayName,
    cv.image
    FROM packagedetails pd
    JOIN marketplaceitems mi ON mi.id = pd.mpItemId
    JOIN plant_care.cropvariety cv ON cv.id = mi.varietyId
    WHERE pd.packageId = ?`, [packageId]);

  return rows.map(row => ({
    id: row.id,
    mpItemId: row.mpItemId,
    displayName: row.displayName,
    image: row.image,
    quantity: row.quantity,
    discount: row.discount,
    price: row.price,
    discountedPrice: row.discountedPrice,
  }));
};

// Getting the package items that have been subtracted (minus items)
exports.getPackageItemMin = async (retailpackageItemsId) => {
  const [rows] = await collectionofficer.promise().query('SELECT * FROM retailpackageitemsMinus WHERE retailpackageItemsId = ?', [retailpackageItemsId]);
  return rows;
};

// Getting the package items that have been added (added items)
exports.getPackageItemAdded = async (retailpackageItemsId) => {
  const [rows] = await collectionofficer.promise().query('SELECT * FROM retailpackageitemsadded WHERE retailpackageItemsId = ?', [retailpackageItemsId]);
  return rows;
};

exports.checkCartDetails = async (id) => {
  return new Promise((resolve, reject) => {
    const sql = "SELECT * FROM retailcart WHERE id = ?";
    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results);
      }
    });
  });
};

exports.deleteCropTask = (cartId) => {
  return new Promise((resolve, reject) => {
    const sql = "DELETE FROM retailcart WHERE id = ?";
    const values = [cartId];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        return reject(err); // Reject promise if an error occurs
      }
      resolve(results);
    });
  });
};

exports.validateCart = (cartId, userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT id FROM cart 
      WHERE id = ? AND userId = ?
    `;
    const values = [cartId, userId];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error validating cart:', err);
        reject(err);
      } else {
        resolve(results.length > 0);
      }
    });
  });
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Real delivery charge for a city (same fallback as the retail DAO)
exports.getCityDeliveryCharge = async (queryable, city) => {
  try {
    const rows = await runQuery(
      queryable,
      `SELECT charge FROM deliverycharge WHERE LOWER(city) = LOWER(?) LIMIT 1`,
      [String(city || "").trim()]
    );
    return rows.length ? parseFloat(rows[0].charge) || 50 : 50;
  } catch {
    return 50;
  }
};

// Amounts for the paying (first) order and for every later recurring order.
exports.buildRecurringRowAmounts = async (queryable, {
  grandTotal, discountAmount, deliveryCharge,
  couponInfo, couponValue, deliveryMethod, cityName, isRecurring,
}) => {
  const gt = parseFloat(grandTotal) || 0;
  const disc = parseFloat(discountAmount) || 0;   // à la carte discount only
  const dc = parseFloat(deliveryCharge) || 0;

  const isFree = !!couponInfo && couponInfo.type === "Free Delivery";
  const couponAmt = couponInfo && !isFree ? (parseFloat(couponValue) || 0) : 0;
  const restored =
    isRecurring && isFree && deliveryMethod === "home"
      ? await exports.getCityDeliveryCharge(queryable, cityName)
      : 0;

  return {
    first: {
      total: r2(gt + disc),
      fullTotal: r2(gt),
      discount: r2(disc),
      deliveryCharge: r2(dc),
    },
    later: {
      total: r2(gt + disc + couponAmt + restored),
      fullTotal: r2(gt + couponAmt + restored),
      discount: r2(disc),
      deliveryCharge: r2(restored > 0 ? restored : dc),
    },
  };
};

exports.createOrderWithTransaction = (connection, orderData) => {
  return new Promise((resolve, reject) => {
    const {
      userId,
      orderApp,
      delivaryMethod,
      centerId,
      buildingType,
      title,
      fullName,
      phonecode1,
      phone1,
      phonecode2,
      phone2,
      // isCoupon,
      // couponValue,
      // couponType,
      // total,
      // fullTotal,
      // discount,
      sheduleType,
      sheduleTime,
      validityPeriod,   // NEW
      selectedDays,     // NEW
      isPackage,
      latitude,
      longitude,
      companycenterId,
      // deliveryCharge,
      isFinalizeImdt
    } = orderData;

    const formatDeliveryMethod = (method) => {
      if (!method || typeof method !== 'string') return method;
      if (method.toLowerCase() === 'home') {
        return 'Delivery';
      }
      return method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
    };

    const formatBuildingType = (type) => {
      if (!type || typeof type !== 'string') return type;
      return type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();
    };

    const formattedDelivaryMethod = formatDeliveryMethod(delivaryMethod);
    const formattedBuildingType = formatBuildingType(buildingType);
    const isPickup = delivaryMethod && delivaryMethod.toLowerCase() === 'pickup';

    const insertOrder = (assignCoMCenId) => {
      const sql = `
        INSERT INTO orders (
          userId, orderApp, delivaryMethod, centerId, buildingType,
          title, fullName, phonecode1, phone1, phonecode2, phone2,
          sheduleType, sheduleTime, validityPeriod, selectedDays,
          isPackage, isFinalizeImdt,
          latitude, longitude, assignCoMCenId
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      const values = [
        userId,
        "Marketplace",
        formattedDelivaryMethod,
        centerId,
        formattedBuildingType,
        title, fullName,
        phonecode1, phone1,
        phonecode2 || null,
        phone2 || null,
        // isCoupon,
        // couponType || null,
        // couponValue,
        // total, fullTotal, discount,
        // parseFloat(deliveryCharge) || 0,
        sheduleType, sheduleTime,
        validityPeriod || null,      // NEW
        selectedDays || null,        // NEW - JSON string, MySQL JSON column accepts a valid JSON text
        isPackage,
        isFinalizeImdt ? 1 : 0,
        latitude, longitude,
        assignCoMCenId
      ];

      console.log('SQL Query:', sql);
      console.log('Values being inserted:', values);
      console.log('Geolocation values - Latitude:', latitude, 'Longitude:', longitude);
      console.log('Recurring values - validityPeriod:', validityPeriod, 'selectedDays:', selectedDays);

      connection.query(sql, values, (err, results) => {
        if (err) {
          console.error('Error creating order in transaction:', err);
          reject(err);
        } else {
          console.log('Order created successfully with ID:', results.insertId);
          resolve(results.insertId);
        }
      });
    };

    if (isPickup) {
      if (!centerId) {
        console.error('Pickup order missing centerId; cannot resolve assignCoMCenId');
        return reject(new Error('centerId is required for pickup orders'));
      }

      const lookupSql = `
        SELECT id FROM collection_officer.distributedcompanycenter
        WHERE centerId = ?
        LIMIT 1
      `;

      connection.query(lookupSql, [centerId], (lookupErr, lookupResults) => {
        if (lookupErr) {
          console.error('Error resolving distributedcompanycenter for centerId:', centerId, lookupErr);
          return reject(lookupErr);
        }

        if (!lookupResults || lookupResults.length === 0) {
          console.error('No distributedcompanycenter found for centerId:', centerId);
          return reject(new Error(`No distributedcompanycenter mapping found for centerId ${centerId}`));
        }

        const resolvedAssignCoMCenId = lookupResults[0].id;
        console.log('Resolved assignCoMCenId from distributedcompanycenter:', resolvedAssignCoMCenId);
        insertOrder(resolvedAssignCoMCenId);
      });
    } else {
      insertOrder(companycenterId);
    }
  });
};

exports.createOrderAddressWithTransaction = (connection, orderId, addressData, buildingType) => {
  return new Promise((resolve, reject) => {
    if (buildingType === 'apartment') {
      const {
        buildingNo,
        buildingName,
        unitNo,
        floorNo,
        houseNo,
        streetName,
        city,
        saveAs // Add this
      } = addressData;

      const sql = `
        INSERT INTO orderapartment (
          orderId, saveAs, buildingNo, buildingName, unitNo, 
          floorNo, houseNo, streetName, city
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const values = [
        orderId,
        saveAs || null,
        buildingNo,
        buildingName,
        unitNo,
        floorNo,
        houseNo || null,
        streetName,
        city
      ];

      connection.query(sql, values, (err, results) => {
        if (err) {
          console.error('Error creating order apartment address in transaction:', err);
          reject(err);
        } else {
          resolve(results.insertId);
        }
      });
    } else if (buildingType === 'house') {
      const { houseNo, streetName, city, saveAs } = addressData; // Add saveAs here

      const sql = `
        INSERT INTO orderhouse (orderId, saveAs, houseNo, streetName, city) 
        VALUES (?, ?, ?, ?, ?)
      `;
      const values = [orderId, saveAs || null, houseNo, streetName, city];

      connection.query(sql, values, (err, results) => {
        if (err) {
          console.error('Error creating order house address in transaction:', err);
          reject(err);
        } else {
          resolve(results.insertId);
        }
      });
    } else {
      reject(new Error('Invalid building type'));
    }
  });
};

exports.getCartItems = (cartId) => {
  return new Promise((resolve, reject) => {
    const getAdditionalItems = () => {
      return new Promise((resolve, reject) => {
        const sql = `
          SELECT productId, qty, unit, 'additional' as itemType
          FROM cartadditionalitems 
          WHERE cartId = ?
        `;
        collectionofficer.query(sql, [cartId], (err, results) => {
          if (err) {
            reject(err);
          } else {
            resolve(results);
          }
        });
      });
    };

    const getPackageItems = () => {
      return new Promise((resolve, reject) => {
        const sql = `
          SELECT packageId, qty, 'package' as itemType
          FROM cartpackage 
          WHERE cartId = ?
        `;
        collectionofficer.query(sql, [cartId], (err, results) => {
          if (err) {
            reject(err);
          } else {
            resolve(results);
          }
        });
      });
    };

    Promise.all([getAdditionalItems(), getPackageItems()])
      .then(([additionalItems, packageItems]) => {
        resolve([...additionalItems, ...packageItems]);
      })
      .catch(reject);
  });
};

exports.checkCartItemsAvailability = (cartId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT COUNT(*) as disabledProductCount
      FROM cartadditionalitems cai
      JOIN marketplaceitems mi ON cai.productId = mi.id
      WHERE cai.cartId = ? AND mi.isEnable = 0
    `;

    const packageSql = `
      SELECT COUNT(*) as invalidPackageCount
      FROM cartpackage cp
      JOIN marketplacepackages mp ON cp.packageId = mp.id
      WHERE cp.cartId = ? AND (mp.isValid = 0 OR mp.status = 'Disabled')
    `;

    Promise.all([
      new Promise((res, rej) => {
        collectionofficer.query(sql, [cartId], (err, results) => {
          if (err) rej(err);
          else res(results[0].disabledProductCount);
        });
      }),
      new Promise((res, rej) => {
        collectionofficer.query(packageSql, [cartId], (err, results) => {
          if (err) rej(err);
          else res(results[0].invalidPackageCount);
        });
      }),
    ])
      .then(([disabledProductCount, invalidPackageCount]) => {
        resolve({
          hasUnavailableItems: disabledProductCount > 0 || invalidPackageCount > 0,
          disabledProductCount,
          invalidPackageCount,
        });
      })
      .catch(reject);
  });
};


exports.saveOrderItemsWithTransaction = (connection, orderId, processOrderId, items) => {
  return new Promise((resolve, reject) => {
    const savePromises = items.map(item => {
      if (item.itemType === 'additional') {
        return exports.saveOrderAdditionalItemWithTransaction(connection, orderId, processOrderId, item); // NEW - pass processOrderId
      } else if (item.itemType === 'package') {
        return exports.saveOrderPackageWithTransaction(connection, processOrderId, item);
      }
    });

    Promise.all(savePromises)
      .then(() => resolve())
      .catch(reject);
  });
};

exports.saveOrderAdditionalItemWithTransaction = (connection, orderId, processOrderId, itemData) => {
  return new Promise((resolve, reject) => {
    const { productId, qty, unit } = itemData;


    const getPriceSQL = `
      SELECT normalPrice, discount, unitType 
      FROM marketplaceitems 
      WHERE id = ?
    `;

    connection.query(getPriceSQL, [productId], (err, priceResults) => {
      if (err) {
        console.error('Error fetching marketplace item price in transaction:', err);
        reject(err);
        return;
      }

      if (priceResults.length === 0) {
        reject(new Error(`Marketplace item with ID ${productId} not found`));
        return;
      }

      const marketplaceItem = priceResults[0];
      const { normalPrice, discount, unitType } = marketplaceItem;


      const normalPricePerKg = parseFloat(normalPrice) || 0;
      const discountPerKg = parseFloat(discount) || 0;

      let calculatedNormalPrice;
      let calculatedPrice;
      let calculatedDiscount;
      let quantityInKg;

      if (unit.toLowerCase() === 'kg') {
        quantityInKg = parseFloat(qty);
        calculatedNormalPrice = normalPricePerKg * quantityInKg;
        calculatedDiscount = discountPerKg * quantityInKg;
        calculatedPrice = calculatedNormalPrice - calculatedDiscount;
        console.log(`Normal Price calculation (kg): ${normalPricePerKg}/kg × ${qty}kg = ${calculatedNormalPrice}`);
        console.log(`Discount calculation (kg): ${discountPerKg}/kg × ${qty}kg = ${calculatedDiscount}`);
        console.log(`Final Price calculation (kg): ${calculatedNormalPrice} - ${calculatedDiscount} = ${calculatedPrice}`);
      } else if (unit.toLowerCase() === 'g') {
        quantityInKg = parseFloat(qty) / 1000; // Convert grams to kg
        calculatedNormalPrice = normalPricePerKg * quantityInKg;
        calculatedDiscount = discountPerKg * quantityInKg;
        calculatedPrice = calculatedNormalPrice - calculatedDiscount;
        console.log(`Normal Price calculation (grams): ${normalPricePerKg}/kg × ${qty}g (${quantityInKg}kg) = ${calculatedNormalPrice}`);
        console.log(`Discount calculation (grams): ${discountPerKg}/kg × ${qty}g (${quantityInKg}kg) = ${calculatedDiscount}`);
        console.log(`Final Price calculation (grams): ${calculatedNormalPrice} - ${calculatedDiscount} = ${calculatedPrice}`);
      } else {
        reject(new Error(`Unsupported unit: ${unit}. Only 'kg' and 'g' are supported.`));
        return;
      }

      const insertSQL = `
        INSERT INTO orderadditionalitems (orderId, proOrderId, productId, qty, unit, normalPrice, price, discount) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const values = [orderId, processOrderId, productId, qty, unit, calculatedNormalPrice, calculatedPrice, calculatedDiscount];

      connection.query(insertSQL, values, (err, results) => {
        if (err) {
          console.error('Error saving order additional item in transaction:', err);
          reject(err);
        } else {
          console.log(`Order additional item saved in transaction: OrderID=${orderId}, ProOrderID=${processOrderId}, ProductID=${productId}, Qty=${qty}, Unit=${unit}, NormalPrice=${calculatedNormalPrice}, Price=${calculatedPrice}, Discount=${calculatedDiscount}`);
          resolve(results.insertId);
        }
      });
    });
  });
};

exports.saveOrderPackageWithTransaction = (connection, processOrderId, packageData) => {
  return new Promise((resolve, reject) => {
    const { packageId, qty } = packageData;

    const sql = `
      INSERT INTO orderpackage (orderId, packageId, qty) 
      VALUES (?, ?, ?)
    `;
    const values = [processOrderId, packageId, qty || 1];

    connection.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error saving order package in transaction:', err);
        reject(err);
      } else {
        console.log(`Order package saved in transaction: ProcessOrderID=${processOrderId}, PackageID=${packageId}, Qty=${qty || 1}`);
        resolve(results.insertId);
      }
    });
  });
};

// ============================================================================
// CART DAO CHANGES
//
//  A) Paste the COUPON HELPERS block near the top of the cart DAO file,
//     right after the `require(...)` lines (it uses `collectionofficer`).
//  B) Replace your existing `exports.createProcessOrderWithTransaction`
//     with the version at the bottom (adds `couponId`).
//
// Every other function in the file stays as it is.
// ============================================================================


// ============================================================================
// A) COUPON HELPERS
// ============================================================================

const MAX_USES_MESSAGE = "The coupon has already reached its maximum number of uses.";

// Thrown for any "this coupon can't be used" case so controllers can answer
// with a clean 400 instead of a generic 500.
class CouponError extends Error {
  constructor(message, code = "COUPON_UNAVAILABLE") {
    super(message);
    this.name = "CouponError";
    this.code = code;
    this.isCouponError = true;
  }
}
exports.CouponError = CouponError;

const runQuery = (queryable, sql, params = []) =>
  new Promise((resolve, reject) => {
    queryable.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

// processorders.couponType is ENUM('Free Delivery','Percentage','Fixed Amount'),
// so the misspelled "Free Delivary" must be normalised before it is stored.
const normalizeCouponType = (type) => (type === "Free Delivary" ? "Free Delivery" : type);

// How many times this user (same id OR same email) already used this coupon
const getUserCouponUsage = async (queryable, couponId, userId) => {
  const rows = await runQuery(
    queryable,
    `
    SELECT COUNT(*) AS userUsed
    FROM processorders po
    JOIN orders o ON o.id = po.orderId
    JOIN marketplaceusers u ON u.id = o.userId
    WHERE po.couponId = ?
      AND (
        u.id = ?
        OR (u.email IS NOT NULL
            AND u.email = (SELECT email FROM marketplaceusers WHERE id = ?))
      )
    `,
    [couponId, userId, userId]
  );
  return Number(rows[0]?.userUsed) || 0;
};

// Cart amounts for the Fixed Amount check, worked out from the live cart in the DB
// (same math as getCartPackageInfoDao / getCartAdditionalInfoDao):
//   packageTotal = packages only, cartTotal = packages + additional items.
exports.getCartCouponTotalsDao = async (cartId) => {
  const [pkgRows, itemRows] = await Promise.all([
    runQuery(
      collectionofficer,
      `SELECT COALESCE(SUM(MP.packageFee * CP.qty), 0) AS price
      FROM cartpackage CP
      JOIN marketplacepackages MP ON MP.id = CP.packageId
      WHERE CP.cartId = ?`,
      [cartId]
    ),
    runQuery(
      collectionofficer,
      `SELECT COALESCE(SUM(
                CASE WHEN AI.unit = 'g'
                     THEN MPI.discountedPrice * (AI.qty / 1000)
                     ELSE MPI.discountedPrice * AI.qty END
              ), 0) AS price
         FROM cartadditionalitems AI
         JOIN marketplaceitems MPI ON MPI.id = AI.productId
        WHERE AI.cartId = ?`,
      [cartId]
    ),
  ]);
  const packageTotal = Number(pkgRows[0]?.price) || 0;
  const itemsTotal = Number(itemRows[0]?.price) || 0;
  return { packageTotal, itemsTotal, cartTotal: packageTotal + itemsTotal };
};

// Shared rule check. With lock = true the coupon row is locked (SELECT ... FOR UPDATE)
// until the surrounding transaction ends, so two orders using the same coupon
// are checked one after the other and can't both take the last slot.
const evaluateCoupon = async (
  queryable,
  { couponCode, userId, deliveryMethod, hasPackages, cartTotals, lock }
) => {
  // Codes are uppercase only. Normalising here covers every caller, even if the
  // request skipped the frontend / Joi conversion. (The column's collation is
  // case-insensitive, so older lowercase codes in the table still match.)
  const normalizedCode = String(couponCode || "").trim().toUpperCase();

  const rows = await runQuery(
    queryable,
    `SELECT *,
          DATE_FORMAT(startDate, '%Y-%m-%d') AS startDay,
          DATE_FORMAT(endDate,   '%Y-%m-%d') AS endDay
     FROM coupon WHERE code = ? LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
    [normalizedCode]
  );
  const coupon = rows[0];

  if (!coupon) {
    throw new CouponError("Coupon not found.", "COUPON_NOT_FOUND");
  }

  const COUPON_UNAVAILABLE_MESSAGE = "This coupon isn't available right now.";

  if (coupon.status === "Disabled") {
    throw new CouponError(COUPON_UNAVAILABLE_MESSAGE, "COUPON_DISABLED");
  }

  const isFreeDelivery = coupon.type === "Free Delivery" || coupon.type === "Free Delivary";
  if (isFreeDelivery && String(deliveryMethod || "").toLowerCase() === "pickup") {
    throw new CouponError(
      "Delivery-free coupons cannot be applied to In-store Pickup orders.",
      "COUPON_NOT_FOR_PICKUP"
    );
  }

  // Date checks: day strings compared in the business timezone
  const today = getLocalDateString(BUSINESS_TZ);
  if (coupon.startDay && today < coupon.startDay) {
    throw new CouponError(
      `This coupon will be valid from ${formatDay(coupon.startDay)}`,
      "COUPON_NOT_STARTED"
    );
  }
  if (coupon.endDay && today > coupon.endDay) {
    throw new CouponError(
      `This coupon has expired on ${formatDay(coupon.endDay)}`,
      "COUPON_EXPIRED"
    );
  }

  // "Applicable To" = Package Only: the order must contain at least one package.
  // ("Entire Value", or NULL on older coupons, has no extra requirement.)
  if (coupon.applicatedTo === "Package Only" && !hasPackages) {
    throw new CouponError(
      "Valid only for orders containing at least one package.",
      "COUPON_PACKAGE_ONLY"
    );
  }

  const userUsed = await getUserCouponUsage(queryable, coupon.id, userId);

  if (coupon.category === "Promos") {
    if (userUsed > 0) {
      throw new CouponError("You have already used this promo coupon.", "PROMO_ALREADY_USED");
    }
  } else if (coupon.category === "Vouchers") {
    if ((Number(coupon.usedCount) || 0) >= (Number(coupon.allowCount) || 0)) {
      throw new CouponError(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
    }
    if (userUsed > 0) {
      throw new CouponError("You have already redeemed this voucher.", "VOUCHER_ALREADY_USED");
    }
  } else if (coupon.category === "Giveaway") {
    if (userUsed > 0) {
      throw new CouponError("You have already used this voucher.", "COUPON_GIVEAWAY_ALREADY_USED");
    }
    if ((Number(coupon.usedCount) || 0) > 0) {
      throw new CouponError(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
    }
  }

  // Minimum purchase, measured on the WHOLE cart (packages + products),
  // even for Package Only coupons. Only checked when the caller passes the live cart totals.
  const priceLimit = Number(coupon.priceLimit);
  if (
    cartTotals &&
    Number(coupon.checkLimit) === 1 &&
    Number.isFinite(priceLimit) &&
    cartTotals.cartTotal < priceLimit
  ) {
    const limit = priceLimit.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    throw new CouponError(
      `This coupon is valid for minimum purchase of Rs. ${limit}`,
      "COUPON_MIN_PURCHASE"
    );
  }

  // Fixed Amount (Promos and Vouchers): the coupon value must be smaller than the amount
  // it comes off (package total for Package Only, the whole cart otherwise).
  // Only checked when the caller passes the live cart totals.
  if (cartTotals && coupon.type === "Fixed Amount") {
    const isPackageOnly = coupon.applicatedTo === "Package Only";
    const base = isPackageOnly ? cartTotals.packageTotal : cartTotals.cartTotal;
    if ((Number(coupon.fixDiscount) || 0) >= base) {
      throw new CouponError(
        isPackageOnly
          ? "Package total must be greater than the voucher value."
          : "Order total must be greater than the Promo Coupon or Voucher value.",
        isPackageOnly ? "PACKAGE_TOTAL_TOO_LOW" : "COUPON_EXCEEDS_TOTAL"
      );
    }
  }

  return coupon;
};

// Read-only pre-check (no lock, no changes). Used BEFORE sending a customer to
// the payment gateway so most failures are caught before any money moves.
exports.assertCouponUsableDao = async ({ couponCode, userId, deliveryMethod, hasPackages, cartTotals }) => {
  const coupon = await evaluateCoupon(collectionofficer, {
    couponCode,
    userId,
    deliveryMethod,
    hasPackages,
    cartTotals,
    lock: false,
  });
  return { couponId: coupon.id, category: coupon.category, type: normalizeCouponType(coupon.type) };
};

// Order-time check + claim, INSIDE the order transaction.
//  1. Locks the coupon row and re-runs every rule against the live data
//     (this is what catches "count was fine at verify time, exceeded now").
//  2. For vouchers, claims one slot with a guarded UPDATE:
//        usedCount = usedCount + 1  WHERE usedCount < allowCount
//     allowCount is never touched. 0 affected rows => limit reached.
//  If the transaction rolls back later, the increment rolls back with it.
exports.reserveCouponWithTransaction = async (
  connection,
  { couponCode, userId, deliveryMethod, hasPackages, cartTotals }
) => {
  const coupon = await evaluateCoupon(connection, {
    couponCode,
    userId,
    deliveryMethod,
    hasPackages,
    cartTotals,
    lock: true,
  });

  if (coupon.category === "Vouchers") {
    const result = await runQuery(
      connection,
      `UPDATE coupon
         SET usedCount = COALESCE(usedCount, 0) + 1
       WHERE id = ?
         AND COALESCE(usedCount, 0) < COALESCE(allowCount, 0)`,
      [coupon.id]
    );
    if (result.affectedRows === 0) {
      throw new CouponError(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
    }

  }

  if (coupon.category === "Giveaway") {
    const result = await runQuery(
      connection,
      `UPDATE coupon
        SET usedCount = COALESCE(usedCount, 0) + 1
      WHERE id = ? AND COALESCE(usedCount, 0) = 0`,
      [coupon.id]
    );
    if (result.affectedRows === 0) {
      throw new CouponError(MAX_USES_MESSAGE, "VOUCHER_LIMIT_REACHED");
    }
  }

  return {
    couponId: coupon.id,
    category: coupon.category,
    type: normalizeCouponType(coupon.type),
  };
};


// ============================================================================
// B) createProcessOrderWithTransaction  (full function, replaces the old one)
//    Change: `couponId` is destructured, added to the INSERT and the values.
// ============================================================================

exports.createProcessOrderWithTransaction = (connection, processOrderData) => {
  return new Promise((resolve, reject) => {

    const {
      orderId,
      transactionId,
      paymentMethod,
      isPaid,
      amount,
      creditPaid,
      moneyPaid,
      status,
      reportStatus,
      sheduleDate,
      isConfirmed,             // 1 when this order's date is the earliest possible date
      isCoupon,
      couponId,                // NEW: coupon.id (null when no coupon / non-paying recurring row)
      couponValue,
      couponType,
      total,
      fullTotal,
      discount,
      deliveryCharge,
      isDeferredCardPayment,   // card chosen, but scheduled after the earliest possible date
      generateQr
    } = processOrderData;

    const formatPaymentMethod = (method) => {
      if (!method || typeof method !== 'string') return method;
      return method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
    };

    const generateAndUploadQRCode = async (invNo) => {
      try {
        const qrCodeBuffer = await QRCode.toBuffer(invNo, {
          errorCorrectionLevel: 'H',
          type: 'png',
          width: 300,
          margin: 1
        });

        const qrCodeUrl = await uploadFileToS3(
          qrCodeBuffer,
          `qr-${invNo}.png`,
          'qrcodes/invoices'
        );

        return qrCodeUrl;
      } catch (error) {
        console.error('Error generating or uploading QR code:', error);
        throw error;
      }
    };

    // Generate the invoice number directly via the stored procedure, inline.
    connection.query('CALL `generate_invoice_number`(@new_inv_no)', [], (err) => {
      if (err) {
        reject(err);
        return;
      }

      connection.query('SELECT @new_inv_no AS inv_no', [], (err2, results) => {
        if (err2) {
          reject(err2);
          return;
        }

        const invNo = results?.[0]?.inv_no;
        if (!invNo) {
          reject(new Error('Failed to generate invoice number.'));
          return;
        }

        (generateQr === false ? Promise.resolve(null) : generateAndUploadQRCode(invNo))
          .then(qrCodeUrl => {
            const formattedPaymentMethod = formatPaymentMethod(paymentMethod);

            let finalIsPaid = isPaid || 0;
            let finalAmount = amount;
            let finalMoneyPaid = parseFloat(moneyPaid) || 0;
            let finalCreditPaid = parseFloat(creditPaid) || 0;
            let finalPaymentMethod = formattedPaymentMethod;

            // Non-paying recurring rows are saved exactly as given (isPaid 0, amount 0, 0, 0)
            const isNonPayingRow = processOrderData.isPayingOrder === false;

            if (isDeferredCardPayment) {
              // Card part not paid yet, but the credit applied IS paid now.
              // amount and creditPaid stay exactly as sent by createOrder.
              finalIsPaid = 0;
              finalMoneyPaid = 0;
            } else if (!isNonPayingRow) {
              const normalizedMethod = formattedPaymentMethod
                ? formattedPaymentMethod.toLowerCase()
                : '';

              if (normalizedMethod === 'cash') {
                finalIsPaid = 0;
                finalAmount = 0;
                finalMoneyPaid = 0;
              } else if (normalizedMethod === 'card') {
                finalIsPaid = 1;
              }

              if (normalizedMethod !== 'cash' && finalCreditPaid > 0 && finalMoneyPaid === 0) {
                finalIsPaid = 1;
                finalPaymentMethod = 'Card';
              }
            }

            const sql = `
              INSERT INTO processorders (
                orderId, invNo, transactionId, paymentMethod, 
                isPaid, amount, creditPaid, moneyPaid, status, reportStatus, qrCode, sheduleDate,
                isConfirmed,
                isCoupon, couponId, couponType, couponValue, total, fullTotal, discount, deliveryCharge
              ) VALUES (?, @new_inv_no, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;

            const values = [
              orderId,
              transactionId || null,
              finalPaymentMethod,
              finalIsPaid,
              finalAmount,
              finalCreditPaid,
              finalMoneyPaid,
              status || 'pending',
              reportStatus || null,
              qrCodeUrl,
              sheduleDate || null,
              isConfirmed ? 1 : 0,
              isCoupon ? 1 : 0,
              couponId || null,        // NEW
              couponType || null,
              couponValue || 0,
              total,
              fullTotal,
              discount,
              deliveryCharge
            ];

            connection.query(sql, values, (err3, insertResults) => {
              if (err3) {
                if (err3.code === 'ER_DUP_ENTRY' && err3.message.includes('invNo')) {
                  exports.createProcessOrderWithTransaction(connection, processOrderData)
                    .then(resolve)
                    .catch(reject);
                } else {
                  console.error('Error creating process order in transaction:', err3);
                  reject(err3);
                }
              } else {
                resolve({
                  insertId: insertResults.insertId,
                  invNo: invNo,
                  qrCodeUrl: qrCodeUrl,
                  isConfirmed: isConfirmed ? 1 : 0
                });
              }
            });
          })
          .catch(reject);
      });
    });
  });
};
// One ordersubcriptions row per recurring order
exports.createOrderSubscriptionWithTransaction = (connection, { orderId, scheduleDates }) => {
  const total = scheduleDates.length;
  const last = scheduleDates[total - 1];

  return runQuery(
    connection,
    `INSERT INTO ordersubcriptions
       (orderId, lastSheduleDate, allSheduleDates, ordCount, remainOrdCount, grpStatus)
     VALUES (?, ?, ?, ?, ?, 'Active')`,
    [
      orderId,
      last,                         // 'YYYY-MM-DD' -> TIMESTAMP
      JSON.stringify(scheduleDates),// ["2026-12-17","2026-12-24",...]
      total,
      Math.max(total - 1, 0),       // first order is already in processorders
    ]
  );
};


// Atomically claim one random unsent giveaway voucher (safe under concurrent orders)
exports.claimRandomGiveawayVoucher = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await runQuery(
      collectionofficer,
      `SELECT * FROM coupon
        WHERE category = 'Giveaway'
          AND COALESCE(usedCount, 0) = 0
          AND COALESCE(isSended, 0) = 0
          AND COALESCE(status, '') <> 'Disabled'
          AND (endDate IS NULL OR endDate >= NOW())
        ORDER BY RAND()
        LIMIT 1`
    );
    if (!rows.length) return null;

    const res = await runQuery(
      collectionofficer,
      `UPDATE coupon SET isSended = 1 WHERE id = ? AND COALESCE(isSended, 0) = 0`,
      [rows[0].id]
    );
    if (res.affectedRows > 0) return rows[0]; // we own it
  }
  return null;
};

exports.releaseGiveawayVoucher = (couponId) =>
  runQuery(collectionofficer, `UPDATE coupon SET isSended = 0 WHERE id = ?`, [couponId]);

exports.getUserEmailInfo = async (userId) => {
  const rows = await runQuery(
    collectionofficer,
    `SELECT firstName, lastName, email FROM marketplaceusers WHERE id = ? LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
};

exports.deductUserCreditWithTransaction = (connection, userId, creditPaid) => {
  return new Promise((resolve, reject) => {
    if (!creditPaid || creditPaid <= 0) {
      // Nothing to deduct
      return resolve({ deducted: 0 });
    }

    // Lock the row to avoid race conditions with concurrent orders
    const selectSql = `
      SELECT creditBalance FROM marketplaceusers 
      WHERE id = ? 
      FOR UPDATE
    `;

    connection.query(selectSql, [userId], (err, results) => {
      if (err) {
        console.error('Error fetching user credit balance:', err);
        return reject(err);
      }

      if (!results || results.length === 0) {
        return reject(new Error("User not found for credit deduction"));
      }

      const currentBalance = parseFloat(results[0].creditBalance) || 0;

      if (creditPaid > currentBalance) {
        return reject(new Error("Insufficient credit balance"));
      }

      const newBalance = Math.round((currentBalance - creditPaid) * 100) / 100;

      const updateSql = `
        UPDATE marketplaceusers 
        SET creditBalance = ? 
        WHERE id = ?
      `;

      connection.query(updateSql, [newBalance, userId], (updateErr) => {
        if (updateErr) {
          console.error('Error deducting credit balance:', updateErr);
          return reject(updateErr);
        }

        resolve({ deducted: creditPaid, newBalance });
      });
    });
  });
};



const TIER_STEP = 25000;
const BONUS_PER_TIER = 250;
const resolveCreditLimitTier = (totalCompletedAmount) => {
  if (totalCompletedAmount < TIER_STEP) return 0;
  return Math.floor(totalCompletedAmount / TIER_STEP) * TIER_STEP;
};

exports.resolveCreditLimitTier = resolveCreditLimitTier;
const resolveBonusForTier = (tier) => (tier / TIER_STEP) * BONUS_PER_TIER;

exports.resolveBonusForTier = resolveBonusForTier;

exports.applyCreditLimitBonusIfEligible = (queryable, userId) => {
  return new Promise((resolve, reject) => {
    exports.getUserCompletedOrdersTotal(queryable, userId)
      .then((totalCompletedAmount) => {
        const targetTier = resolveCreditLimitTier(totalCompletedAmount);

        if (targetTier === 0) {
          return resolve({ applied: false, tier: 0, totalCompletedAmount });
        }

        const targetBonus = resolveBonusForTier(targetTier);

        const sql = `
          UPDATE marketplaceusers
          SET creditLimit = creditLimit + (? - ((creditLimitBonusTier / ?) * ?)),
              creditLimitBonusTier = ?
          WHERE id = ? AND creditLimitBonusTier < ?
        `;

        const priorTierSql = `SELECT creditLimitBonusTier FROM marketplaceusers WHERE id = ? LIMIT 1`;

        queryable.query(priorTierSql, [userId], (priorErr, priorResults) => {
          if (priorErr) {
            console.error('Error reading prior credit limit bonus tier:', priorErr);
            return reject(priorErr);
          }

          const priorTier = priorResults?.[0]?.creditLimitBonusTier || 0;
          const priorBonus = resolveBonusForTier(priorTier);
          const netDelta = targetBonus - priorBonus;

          queryable.query(
            sql,
            [targetBonus, TIER_STEP, BONUS_PER_TIER, targetTier, userId, targetTier],
            (err, result) => {
              if (err) {
                console.error('Error applying credit limit bonus:', err);
                return reject(err);
              }

              const applied = result.affectedRows > 0;
              if (applied) {
                console.log(`Credit limit bonus applied for user ${userId}: tier ${priorTier} -> ${targetTier} (+${netDelta} net, creditLimit bonus now ${targetBonus} total)`);
              } else {
                console.log(`Credit limit bonus already applied for user ${userId} at tier ${targetTier}, skipping`);
              }

              resolve({ applied, tier: targetTier, netDelta, totalCompletedAmount });
            }
          );
        });
      })
      .catch(reject);
  });
};

exports.clearCart = (cartId) => {
  return new Promise((resolve, reject) => {

    const deleteAdditionalItemsSql = `DELETE FROM cartadditionalitems WHERE cartId = ?`;
    collectionofficer.query(deleteAdditionalItemsSql, [cartId], (err) => {
      if (err) {
        console.error('Error deleting cart additional items:', err);
        reject(err);
        return;
      }


      const deletePackagesSql = `DELETE FROM cartpackage WHERE cartId = ?`;
      collectionofficer.query(deletePackagesSql, [cartId], (err) => {
        if (err) {
          console.error('Error deleting cart packages:', err);
          reject(err);
          return;
        }

        const deleteCartSql = `DELETE FROM cart WHERE id = ?`;
        collectionofficer.query(deleteCartSql, [cartId], (err, results) => {
          if (err) {
            console.error('Error deleting cart:', err);
            reject(err);
          } else {
            resolve(results.affectedRows > 0);
          }
        });
      });
    });
  });
};

exports.getOrderById = (orderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT o.*, po.paymentMethod, po.status as paymentStatus, po.isPaid
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      WHERE o.id = ?
    `;
    const values = [orderId];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error getting order by ID:', err);
        reject(err);
      } else {
        resolve(results[0] || null);
      }
    });
  });
};

exports.getOrdersByUserId = (userId, limit = 10, offset = 0) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT o.*, po.paymentMethod, po.status as paymentStatus, po.isPaid
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      WHERE o.userId = ?
      ORDER BY o.createdAt DESC
      LIMIT ? OFFSET ?
    `;
    const values = [userId, limit, offset];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error getting orders by user ID:', err);
        reject(err);
      } else {
        resolve(results);
      }
    });
  });
};

exports.updateOrderStatus = (orderId, status) => {
  return new Promise((resolve, reject) => {
    const sql = `
      UPDATE processorders 
      SET status = ? 
      WHERE orderId = ?
    `;
    const values = [status, orderId];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error updating order status:', err);
        reject(err);
      } else {
        resolve(results.affectedRows > 0);
      }
    });
  });
};

exports.updatePaymentStatus = (orderId, isPaid, transactionId = null) => {
  return new Promise((resolve, reject) => {
    const sql = `
      UPDATE processorders 
      SET isPaid = ?, transactionId = ? 
      WHERE orderId = ?
    `;
    const values = [isPaid, transactionId, orderId];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error updating payment status:', err);
        reject(err);
      } else {
        resolve(results.affectedRows > 0);
      }
    });
  });
};

exports.getPickupCenters = () => {
  return new Promise((resolve, reject) => {
    const query = `
      SELECT 
        dc.id as centerId,
        dc.centerName,
        dc.longitude,
        dc.latitude,
        dc.city,
        dc.district,
        dc.province,
        dc.country
      FROM distributedcenter dc
      WHERE dc.longitude IS NOT NULL 
        AND dc.latitude IS NOT NULL 
        AND dc.centerName IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM distributedcompanycenter dcc
          INNER JOIN centerowncity coc ON coc.companyCenterId = dcc.id
          WHERE dcc.centerId = dc.id
        )
      ORDER BY dc.centerName ASC
    `;

    collectionofficer.query(query, (error, results) => {
      if (error) {
        console.error('Error fetching pickup centers:', error);
        reject(error);
      } else {
        resolve(results);
      }
    });
  });
};

exports.getNearestCitiesDao = () => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        dc.id,
        dc.city,
        dc.charge,
        coc.companyCenterId AS companycenterId,
        dc.createdAt
      FROM deliverycharge dc
      INNER JOIN centerowncity coc ON dc.id = coc.cityId
      ORDER BY dc.city ASC
    `;

    collectionofficer.query(sql, (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results);
      }
    });
  });
};

exports.getUserCompletedOrdersTotal = (queryable, userId) => {
  return new Promise((resolve, reject) => {
    if (!queryable || typeof queryable.query !== 'function') {
      return reject(new Error(
        `getUserCompletedOrdersTotal: expected a queryable connection/pool as the first argument, got: ${typeof queryable}`
      ));
    }
    if (userId === undefined || userId === null) {
      return reject(new Error('getUserCompletedOrdersTotal: userId is required'));
    }

    const sql = `
      SELECT COALESCE(SUM(po.amount), 0) AS totalAmount
      FROM processorders po
      INNER JOIN orders o ON o.id = po.orderId
      WHERE o.userId = ?
        AND po.status IN ('Delivered', 'Picked Up')
    `;

    queryable.query(sql, [userId], (err, results) => {
      if (err) {
        console.error('Error getting user completed orders total:', err);
        reject(err);
      } else {
        resolve(parseFloat(results[0].totalAmount) || 0);
      }
    });
  });
};

exports.getUserCreditLimit = (queryable, userId) => {
  return new Promise((resolve, reject) => {
    if (!queryable || typeof queryable.query !== 'function') {
      return reject(new Error(
        `getUserCreditLimit: expected a queryable connection/pool as the first argument, got: ${typeof queryable}`
      ));
    }
    if (userId === undefined || userId === null) {
      return reject(new Error('getUserCreditLimit: userId is required'));
    }

    const sql = `
      SELECT creditLimit
      FROM marketplaceusers
      WHERE id = ?
      LIMIT 1
    `;

    queryable.query(sql, [userId], (err, results) => {
      if (err) {
        console.error('Error getting user credit limit:', err);
        reject(err);
      } else {
        const creditLimit = results.length > 0 && results[0].creditLimit !== null
          ? parseFloat(results[0].creditLimit)
          : 2000;
        resolve(creditLimit);
      }
    });
  });
};

exports.recurringUpdateOrderAdditionalItems = (connection, orderId) => {
  return new Promise((resolve, reject) => {

    const sql = `
    UPDATE orderadditionalitems oai
    JOIN marketplaceitems m ON m.id = oai.productId
    SET
      oai.normalPrice = m.normalPrice   * oai.qty,
      oai.price       = m.discountedPrice * oai.qty,
      oai.discount    = m.discount      * oai.qty
    WHERE oai.proOrderId = ?;
    `;
    const values = [orderId];

    connection.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error orderadditionalItems for reccuring:', err);
        reject(err);
      } else {
        console.log(`Order package saved in transaction: orderadditionalItems for reccuring`);
        resolve(results);
      }
    });
  });
};

exports.recurringUpdateProcessingOrderValues = (connection, orderId) => {
  return new Promise((resolve, reject) => {

    const sql = `
          UPDATE processorders p
          SET
            p.total = COALESCE(
                        (SELECT SUM(oai.normalPrice)
                        FROM orderadditionalitems oai
                        WHERE oai.proOrderId = p.id), 0
                      )
                      + COALESCE(
                        (SELECT mp.packageFee
                        FROM orderpackage op
                        JOIN marketplacepackages mp ON mp.id = op.packageId
                        WHERE op.orderId = p.id
                        LIMIT 1), 0
                      ),

            p.fullTotal = COALESCE(
                            (SELECT SUM(oai.price)
                            FROM orderadditionalitems oai
                            WHERE oai.proOrderId = p.id), 0
                          )
                          + COALESCE(
                            (SELECT mp.packageFee
                            FROM orderpackage op
                            JOIN marketplacepackages mp ON mp.id = op.packageId
                            WHERE op.orderId = p.id
                            LIMIT 1), 0
                          ),

            p.discount = COALESCE(
                          (SELECT SUM(oai.discount)
                            FROM orderadditionalitems oai
                            WHERE oai.proOrderId = p.id), 0
                        )
          WHERE p.id = ?;
        `;
    const values = [orderId];

    connection.query(sql, values, (err, results) => {
      if (err) {
        console.error('Error processorder price for reccuring:', err);
        reject(err);
      } else {
        console.log(`Order package saved in transaction: processorder price for reccuring`);
        resolve(results);
      }
    });
  });
};

// Save a delivery address to the user's Saved Addresses, skipping duplicates
exports.saveUserAddressIfNew = async (userId, buildingType, data) => {
  const isApartment = buildingType === 'apartment';
  const table = isApartment ? 'apartment' : 'house';
  const clean = (v) => String(v ?? '').trim() || null;

  // columns that decide whether it's the same address
  const address = {
    houseNo: clean(data.houseNo),
    streetName: clean(data.streetName),
    city: clean(data.city),
    ...(isApartment && {
      buildingNo: clean(data.buildingNo),
      buildingName: clean(data.buildingName),
      unitNo: clean(data.unitNo),
      floorNo: clean(data.floorNo),
    }),
  };

  // NULLIF treats '' and NULL in old rows as the same
  const where = Object.keys(address).map(() => "NULLIF(??, '') <=> ?").join(' AND ');
  const existing = await runQuery(
    collectionofficer,
    `SELECT id FROM ?? WHERE customerId = ? AND ${where} LIMIT 1`,
    [table, userId, ...Object.entries(address).flat()]
  );
  if (existing.length) return false;

  await runQuery(collectionofficer, 'INSERT INTO ?? SET ?', [
    table,
    {
      customerId: userId,
      saveAs: clean(data.saveAs),
      billingTitle: clean(data.title),
      billingName: clean(data.fullName),
      billingPhoneCode1: clean(data.phoneCode1),
      billingPhone1: clean(data.phone1),
      billingPhoneCode2: clean(data.phoneCode2),
      billingPhone2: clean(data.phone2),
      longitude: data.longitude || null,
      latitude: data.latitude || null,
      ...address,
    },
  ]);
  return true;
};