const CartDao = require("../dao/Cart-dao");
const ProductValidate = require("../validations/product-validation");
const { createOrderValidationSchema } = require('../validations/order-validation');
const {
  plantcare,
  collectionofficer,
  marketPlace,
  dash,
} = require("../startup/database");
const { parse } = require("dotenv");
const ProductDao = require("../dao/Product-dao");
const { getScheduleWindow, generateScheduleDates } = require('../utils/sheduleGenarator');


exports.getTrueCart = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);
  try {
    const userId = req.params.userId;
    const cart = await CartDao.getTrueCart(userId);
    console.log("Cart retrieved:", userId);
    if (cart.length === 0) {
      return res.json({
        status: false,
        message: "No cart found",
        cart: [],
      });
    }
    res.status(200).json({
      status: true,
      message: "cart found.",
      cart: cart,
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during retrieval." });
  }
};

exports.getCartDetails = async (req, res) => {
  const { userId } = req.params;

  try {
    const cart = await CartDao.getCartByUserId(userId);
    if (!cart) return res.status(404).json({ message: 'Cart not found' });

    const result = { cartId: cart.id };

    if (cart.isAditional) {
      result.additionalItems = await CartDao.getAdditionalItems(cart.id);
    }

    if (cart.isPackage) {
      const packageItems = await CartDao.getPackageItems(cart.id);
      result.packageItems = await Promise.all(packageItems.map(async (pkg) => {
        const baseDetails = await CartDao.getPackageDetails(pkg.packageId);

        if (pkg.isMin) {
          const minusItems = await CartDao.getPackageItemMin(pkg.id);
          baseDetails.forEach(item => {
            const minus = minusItems.find(m => m.packageItemId === item.id);
            if (minus) item.quantity -= minus.qty;
          });
        }

        if (pkg.isAdded) {
          const addedItems = await CartDao.getPackageItemAdded(pkg.id);
          addedItems.forEach(add => {
            const existing = baseDetails.find(i => i.id === add.packageItemId);
            if (existing) {
              existing.quantity += add.qty;
            } else {
              baseDetails.push({ ...add, id: add.packageItemId });
            }
          });
        }

        return {
          packageId: pkg.packageId,
          finalItems: baseDetails
        };
      }));
    }

    res.json(result);

  } catch (error) {
    console.error('DAO error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// one time method to create order with transaction
// exports.createOrder = (req, res) => {
//   return new Promise((resolve, reject) => {
//     const { error, value } = createOrderValidationSchema.validate(req.body, {
//       abortEarly: false,
//       stripUnknown: true,
//     });

//     if (error) {
//       return res.status(400).json({
//         status: false,
//         error: 'Validation failed',
//         details: error.details.map((d) => d.message),
//       });
//     }

//     // Use the validated & sanitized `value` from here on instead of req.body
//     const {
//       cartId,
//       checkoutDetails,
//       paymentMethod,
//       discountAmount,
//       grandTotal,
//       orderApp = 'Marketplace',
//       deliveryCharge = 0,
//       creditPaid = 0,
//       moneyPaid = 0,
//       isFinalizeImdt = 0,
//     } = value;

//     console.log('grandTotal:', grandTotal);
//     console.log('creditPaid:', creditPaid, 'moneyPaid:', moneyPaid);
//     console.log('checkoutDetails received:', checkoutDetails);

//     const { userId } = req.user;
//     console.log('userId for order:', userId);
//     console.log("Order creation started", { cartId, userId });

//     if (!cartId) {
//       return res.status(400).json({ error: "Cart ID is required" });
//     }
//     if (!checkoutDetails) {
//       return res.status(400).json({ error: "Checkout details are required" });
//     }
//     if (!grandTotal || grandTotal <= 0) {
//       return res.status(400).json({ error: "Valid grand total is required" });
//     }
//     if (!paymentMethod) {
//       return res.status(400).json({ error: "Payment method is required" });
//     }

//     const parsedCreditPaid = parseFloat(creditPaid) || 0;
//     const parsedMoneyPaid = parseFloat(moneyPaid) || 0;
//     const combinedPaid = Math.round((parsedCreditPaid + parsedMoneyPaid) * 100) / 100;
//     const roundedGrandTotal = Math.round(parseFloat(grandTotal) * 100) / 100;

//     if (Math.abs(combinedPaid - roundedGrandTotal) > 0.01) {
//       return res.status(400).json({
//         error: "creditPaid and moneyPaid must add up to the grand total"
//       });
//     }

//     const {
//       buildingType, houseNo, street, cityName, buildingNo, buildingName,
//       flatNumber, floorNumber, deliveryMethod, title, phoneCode1, phone1,
//       phoneCode2, phone2, scheduleType, deliveryDate, timeSlot, fullName,
//       centerId, couponValue = 0, isCoupon = false, geoLatitude = null,
//       geoLongitude = null, companycenterId,
//       couponType = null,
//       saveAs = null,
//       selectedDays = null,   // NEW - JSON string of full day names, e.g. '["Thursday","Saturday"]'
//       validPeriod = null,    // NEW - weeks, e.g. "04"
//       sheduleDate = null,    // NEW - nearest scheduled order date (ISO string) — goes to processorders only
//     } = checkoutDetails;

//     console.log('Coupon details extracted:', { couponValue, isCoupon });
//     console.log('Geolocation details extracted:', { geoLatitude, geoLongitude });
//     console.log('SaveAs extracted:', saveAs);
//     console.log('Recurring schedule extracted:', { selectedDays, validPeriod, sheduleDate });

//     if (!deliveryMethod || !title || !phone1 || !fullName) {
//       return res.status(400).json({
//         error: "Missing required checkout details: deliveryMethod, title, phone1, or fullName"
//       });
//     }

//     if (deliveryMethod === 'home') {
//       if (buildingType === 'apartment') {
//         if (!buildingNo || !buildingName || !flatNumber || !floorNumber) {
//           return res.status(400).json({
//             error: "For apartment delivery, buildingNo, buildingName, flatNumber, and floorNumber are required"
//           });
//         }
//       } else if (buildingType === 'house') {
//         if (!houseNo || !street) {
//           return res.status(400).json({
//             error: "For house delivery, houseNo and street are required"
//           });
//         }
//       }
//       if (!cityName) {
//         return res.status(400).json({
//           error: "City name is required for home delivery"
//         });
//       }
//     } else if (deliveryMethod === 'pickup') {
//       if (!centerId) {
//         return res.status(400).json({
//           error: "Center ID is required for pickup delivery"
//         });
//       }
//     }

//     let orderId;
//     let processOrderResult;
//     let addressId;
//     let cartItems = [];
//     let creditDeductionResult = { deducted: 0, newBalance: null };
//     let creditLimitBonusResult = { applied: false };

//     let released = false;
//     const releaseConnection = (connection) => {
//       if (!released && connection) {
//         released = true;
//         connection.release();
//       }
//     };

//     // Sentinel used to short-circuit the .then() chain without throwing —
//     // this keeps ITEMS_UNAVAILABLE out of the error/catch path and off the
//     // error logs, since it's an expected business outcome, not a failure.
//     const ITEMS_UNAVAILABLE_SENTINEL = Symbol('ITEMS_UNAVAILABLE');

//     collectionofficer.getConnection((err, connection) => {
//       if (err) {
//         console.error('Error getting database connection:', err);
//         return res.status(500).json({ error: "Database connection error" });
//       }

//       connection.beginTransaction((err) => {
//         if (err) {
//           console.error('Error starting transaction:', err);
//           releaseConnection(connection);
//           res.status(500).json({ error: "Transaction start error" });
//           return resolve();
//         }

//         console.log('Transaction started');

//         CartDao.validateCart(cartId, userId)
//           .then((cartExists) => {
//             if (!cartExists) {
//               throw new Error("Cart not found or doesn't belong to user");
//             }
//             return CartDao.checkCartItemsAvailability(cartId);
//           })
//           .then((availability) => {
//             if (availability.hasUnavailableItems) {
//               console.log('Order not placed — some cart items are no longer available:', availability);
//               return ITEMS_UNAVAILABLE_SENTINEL; // resolve, don't throw
//             }
//             return CartDao.getCartItems(cartId);
//           })
//           .then((itemsOrSentinel) => {
//             if (itemsOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
//               return ITEMS_UNAVAILABLE_SENTINEL; // pass it straight through
//             }

//             cartItems = itemsOrSentinel;
//             console.log('Retrieved cart items from backend:', cartItems.length);

//             if (!cartItems || cartItems.length === 0) {
//               throw new Error("Cart is empty. Cannot create order.");
//             }

//             const orderData = {
//               userId,
//               orderApp,
//               delivaryMethod: deliveryMethod,
//               centerId: centerId || null,
//               buildingType: deliveryMethod === 'home' ? buildingType : null,
//               title, fullName,
//               phonecode1: phoneCode1, phone1,
//               phonecode2: phoneCode2, phone2,
//               sheduleType: scheduleType || null,
//               sheduleTime: timeSlot || null,
//               validityPeriod: validPeriod ? parseInt(validPeriod, 10) : null,   // NEW
//               selectedDays: selectedDays || null,                                // NEW - passed straight through as JSON string
//               isPackage: cartItems.some(item => item.itemType === 'package') ? 1 : 0,
//               latitude: geoLatitude ? parseFloat(geoLatitude) : null,
//               longitude: geoLongitude ? parseFloat(geoLongitude) : null,
//               companycenterId: parseInt(companycenterId) || null,
//               isFinalizeImdt: isFinalizeImdt ? 1 : 0
//             };

//             console.log('Final orderData being sent:', orderData);
//             return CartDao.createOrderWithTransaction(connection, orderData);
//           })
//           .then((newOrderIdOrSentinel) => {
//             if (newOrderIdOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
//               return ITEMS_UNAVAILABLE_SENTINEL;
//             }

//             if (!newOrderIdOrSentinel) {
//               throw new Error("Failed to create order");
//             }
//             orderId = newOrderIdOrSentinel;
//             console.log('Order created with ID:', orderId);

//             if (deliveryMethod === 'home') {
//               const addressData = {
//                 buildingNo, buildingName,
//                 unitNo: flatNumber, floorNo: floorNumber,
//                 houseNo, streetName: street, city: cityName,
//                 saveAs: saveAs || null // Add this
//               };
//               return CartDao.createOrderAddressWithTransaction(
//                 connection, orderId, addressData, buildingType
//               );
//             } else {
//               console.log('Skipping address creation for pickup delivery');
//               return Promise.resolve(null);
//             }
//           })
//           .then((newAddressIdOrSentinel) => {
//             if (newAddressIdOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
//               return ITEMS_UNAVAILABLE_SENTINEL;
//             }

//             addressId = newAddressIdOrSentinel;
//             if (addressId) {
//               console.log('Order address created with ID:', addressId);
//             }

//             const processOrderData = {
//               orderId,
//               paymentMethod,
//               amount: parseFloat(grandTotal),
//               creditPaid: parsedCreditPaid,
//               moneyPaid: parsedMoneyPaid,
//               status: 'Ordered',
//               isPaid: 0,
//               // Use the recurring nearest-order date if present, otherwise the one-time deliveryDate
//               sheduleDate: sheduleDate
//                 ? new Date(sheduleDate)
//                 : (deliveryDate ? new Date(deliveryDate) : null),
//               isCoupon: isCoupon ? 1 : 0,
//               couponValue: parseFloat(couponValue) || 0,
//               couponType: isCoupon ? couponType : null,
//               total: parseFloat(grandTotal) + parseFloat(discountAmount) || 0,
//               fullTotal: parseFloat(grandTotal) || 0,
//               discount: parseFloat(discountAmount) || 0,
//               deliveryCharge: parseFloat(deliveryCharge) || 0,
//             };

//             return CartDao.createProcessOrderWithTransaction(connection, processOrderData);
//           })
//           .then((processOrderResOrSentinel) => {
//             if (processOrderResOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
//               return ITEMS_UNAVAILABLE_SENTINEL;
//             }

//             processOrderResult = processOrderResOrSentinel;
//             console.log('Process order created:', processOrderResult);

//             return CartDao.saveOrderItemsWithTransaction(
//               connection, orderId, processOrderResult.insertId, cartItems
//             );
//           })
//           .then((sentinelOrVoid) => {
//             if (sentinelOrVoid === ITEMS_UNAVAILABLE_SENTINEL) {
//               return ITEMS_UNAVAILABLE_SENTINEL;
//             }

//             console.log('Order items saved successfully');

//             return CartDao.applyCreditLimitBonusIfEligible(connection, userId)
//               .then((bonusResult) => {
//                 creditLimitBonusResult = bonusResult;
//                 console.log('Credit limit bonus check result:', creditLimitBonusResult);
//                 return CartDao.deductUserCreditWithTransaction(connection, userId, parsedCreditPaid);
//               });
//           })
//           .then((deductionResultOrSentinel) => {
//             if (deductionResultOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
//               connection.rollback(() => {
//                 releaseConnection(connection);
//                 res.status(409).json({
//                   status: false,
//                   code: "ITEMS_UNAVAILABLE",
//                   error: "Some Items No Longer Available!",
//                 });
//                 resolve();
//               });
//               return;
//             }

//             creditDeductionResult = deductionResultOrSentinel;
//             console.log('Credit deduction result:', creditDeductionResult);

//             connection.commit((commitErr) => {
//               if (commitErr) {
//                 console.error('Error committing transaction:', commitErr);
//                 connection.rollback(() => {
//                   console.log('Transaction rolled back due to commit error');
//                   releaseConnection(connection);
//                   res.status(500).json({ error: "Transaction commit failed" });
//                   resolve();
//                 });
//                 return;
//               }

//               console.log('Transaction committed successfully');
//               releaseConnection(connection);

//               CartDao.clearCart(cartId)
//                 .then((cartCleared) => {
//                   if (cartCleared) {
//                     console.log(`Cart ${cartId} cleared successfully`);
//                   } else {
//                     console.warn(`Cart ${cartId} was not found or already cleared`);
//                   }
//                 })
//                 .catch((cartError) => {
//                   console.warn('Warning: Could not clear cart:', cartError);
//                 })
//                 .finally(() => {
//                   console.log("Order creation success", {
//                     orderId,
//                     processOrderId: processOrderResult.insertId,
//                     userId,
//                     newCreditBalance: creditDeductionResult.newBalance,
//                     creditLimitBonusApplied: creditLimitBonusResult.applied,
//                     creditLimitBonusTier: creditLimitBonusResult.tier
//                   });

//                   res.status(201).json({
//                     status: true,
//                     message: "Order created successfully",
//                     orderId: orderId,
//                     processOrderId: processOrderResult.insertId,
//                     data: {
//                       orderId,
//                       processOrderId: processOrderResult.insertId,
//                       invoiceNumber: processOrderResult.invNo,
//                       qrCodeUrl: processOrderResult.qrCodeUrl,
//                       total: grandTotal,
//                       status: 'Ordered',
//                       creditPaid: parsedCreditPaid,
//                       moneyPaid: parsedMoneyPaid,
//                       newCreditBalance: creditDeductionResult.newBalance
//                     }
//                   });
//                   resolve();
//                 });
//             });
//           })
//           .catch((error) => {
//             // Only genuine failures land here now — ITEMS_UNAVAILABLE never throws
//             console.error("Error in createOrder transaction:", error);

//             connection.rollback(() => {
//               console.log('Transaction rolled back due to error');
//               releaseConnection(connection);

//               if (error.message === "Cart not found or doesn't belong to user") {
//                 res.status(404).json({ error: error.message });
//               } else if (error.message === "Cart is empty. Cannot create order.") {
//                 res.status(400).json({ error: error.message });
//               } else if (error.message === "Insufficient credit balance") {
//                 res.status(400).json({ error: error.message });
//               } else {
//                 res.status(500).json({
//                   error: "An unexpected error occurred while creating order",
//                   message: process.env.NODE_ENV === 'development' ? error.message : undefined
//                 });
//               }
//               resolve();
//             });
//           });
//       });
//     });
//   });
// };

// ruccuring option for order placement

exports.createOrder = (req, res) => {
  return new Promise(async (resolve, reject) => {
    const { error, value } = createOrderValidationSchema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      res.status(400).json({
        status: false,
        error: 'Validation failed',
        details: error.details.map((d) => d.message),
      });
      return resolve();
    }

    const {
      cartId,
      checkoutDetails,
      paymentMethod,
      discountAmount,
      grandTotal,
      orderApp = 'Marketplace',
      deliveryCharge = 0,
      creditPaid = 0,
      moneyPaid = 0,
      isFinalizeImdt = 0,
    } = value;

    console.log('grandTotal:', grandTotal);
    console.log('creditPaid:', creditPaid, 'moneyPaid:', moneyPaid);
    console.log('checkoutDetails received:', checkoutDetails);

    const { userId } = req.user;
    console.log('userId for order:', userId);
    console.log("Order creation started", { cartId, userId });

    const fail = (status, body) => {
      res.status(status).json(body);
      return resolve();
    };

    if (!cartId) return fail(400, { error: "Cart ID is required" });
    if (!checkoutDetails) return fail(400, { error: "Checkout details are required" });
    if (!grandTotal || grandTotal <= 0) return fail(400, { error: "Valid grand total is required" });
    if (!paymentMethod) return fail(400, { error: "Payment method is required" });

    // Parse only here. The creditPaid + moneyPaid split is validated further down,
    // once we know whether the card payment is deferred (depends on the schedule date).
    const parsedCreditPaid = Math.round((parseFloat(creditPaid) || 0) * 100) / 100;
    const parsedMoneyPaid = Math.round((parseFloat(moneyPaid) || 0) * 100) / 100;
    const roundedGrandTotal = Math.round(parseFloat(grandTotal) * 100) / 100;

    const {
      buildingType, houseNo, street, cityName, buildingNo, buildingName,
      flatNumber, floorNumber, deliveryMethod, title, phoneCode1, phone1,
      phoneCode2, phone2, scheduleType, deliveryDate, timeSlot, fullName,
      centerId, couponValue = 0, isCoupon = false, geoLatitude = null,
      geoLongitude = null, companycenterId,
      couponCode = null,          // needed to look the coupon up on the server
      couponType = null,
      saveAs = null,
      selectedDays = null,
      validPeriod = null,
      sheduleDate = null,
    } = checkoutDetails;

    console.log('Coupon details extracted:', { couponValue, isCoupon, couponCode });
    console.log('Geolocation details extracted:', { geoLatitude, geoLongitude });
    console.log('SaveAs extracted:', saveAs);
    console.log('Recurring schedule extracted:', { selectedDays, validPeriod, sheduleDate });

    if (!deliveryMethod || !title || !phone1 || !fullName) {
      return fail(400, {
        error: "Missing required checkout details: deliveryMethod, title, phone1, or fullName"
      });
    }

    // A coupon can't be applied without its code
    if (isCoupon && !String(couponCode || '').trim()) {
      return fail(400, { error: "Coupon code is required when a coupon is applied" });
    }

    if (deliveryMethod === 'home') {
      if (buildingType === 'apartment') {
        if (!buildingNo || !buildingName || !flatNumber || !floorNumber) {
          return fail(400, {
            error: "For apartment delivery, buildingNo, buildingName, flatNumber, and floorNumber are required"
          });
        }
      } else if (buildingType === 'house') {
        if (!houseNo || !street) {
          return fail(400, {
            error: "For house delivery, houseNo and street are required"
          });
        }
      }
      if (!cityName) {
        return fail(400, { error: "City name is required for home delivery" });
      }
    } else if (deliveryMethod === 'pickup') {
      if (!centerId) {
        return fail(400, { error: "Center ID is required for pickup delivery" });
      }
    }

    // ------------------------------------------------------------------
    // Build the schedule dates BEFORE opening the DB connection, using the
    // SAME rules as getCheckoutScheduleInfo / OrderListModal (gap days,
    // 6 PM cutoff, one-time package end dates). Client dates are never
    // trusted for recurring orders.
    // ------------------------------------------------------------------
    let scheduleDates;
    let scheduleWindow;
    const isRecurring = (scheduleType || "One Time") !== "One Time";

    let oneTimePackages;
    let buyerType;
    try {
      [oneTimePackages, buyerType] = await Promise.all([
        ProductDao.getCheckoutOneTimePackagesDao(userId),
        ProductDao.getUserBuyerTypeDao(userId),
      ]);
    } catch (pkgErr) {
      console.error('Failed to load schedule data:', pkgErr);
      return fail(500, { error: "Could not verify schedule dates" });
    }

    try {
      scheduleWindow = getScheduleWindow(oneTimePackages, buyerType);
      console.log('Schedule window:', {
        buyerType,
        gapDays: scheduleWindow.gapDays,
        earliestDate: scheduleWindow.earliestDate,
      });

      scheduleDates = generateScheduleDates({
        scheduleType: scheduleType || "One Time",
        // One Time: the date the user picked (YYYY-MM-DD).
        // Fallback: date part of sheduleDate.
        deliveryDate: (deliveryDate ? String(deliveryDate).slice(0, 10) : null) || (sheduleDate ? String(sheduleDate).slice(0, 10) : null),
        selectedDays,
        validPeriod,
        window: scheduleWindow,
      });
    } catch (scheduleErr) {
      console.error('Schedule validation failed:', scheduleErr.message);
      return fail(400, {
        status: false,
        code: "INVALID_SCHEDULE",
        error: 'Invalid schedule details',
        details: scheduleErr.message,
      });
    }

    // Dates are already ascending; index 0 is the earliest = the paying order
    console.log(`Generated ${scheduleDates.length} schedule date(s):`, scheduleDates);

    // ------------------------------------------------------------------
    // Deferred card payment:
    // Card chosen and money is still owed after credit, but the first schedule
    // date is NOT the earliest possible date -> the frontend skipped the payment
    // gateway, so the card part is not paid yet.
    //   - Credit that the customer applied IS paid now (recorded + deducted).
    //   - moneyPaid is recorded as 0 (the card part is paid later).
    //   - amount is recorded as 0 (nothing is charged now).
    // Orders fully covered by credit are NOT deferred.
    // ------------------------------------------------------------------
    const toDateStr = (v) => (v ? String(v).slice(0, 10) : null);
    const earliestPossibleDate = toDateStr(scheduleWindow?.earliestDate);

    // Amount still to be paid by card after credit
    const remainingAfterCredit = Math.round((roundedGrandTotal - parsedCreditPaid) * 100) / 100;

    const isDeferredCardPayment =
      String(paymentMethod || '').toLowerCase() === 'card' &&
      remainingAfterCredit > 0 &&
      toDateStr(scheduleDates[0]) !== earliestPossibleDate;

    // Validate the credit / money split
    if (parsedCreditPaid > roundedGrandTotal + 0.01) {
      return fail(400, { error: "creditPaid cannot exceed the grand total" });
    }
    // Deferred card payment: moneyPaid is ignored (recorded as 0 below),
    // so only non-deferred orders need creditPaid + moneyPaid == grandTotal.
    if (
      !isDeferredCardPayment &&
      Math.abs(parsedCreditPaid + parsedMoneyPaid - roundedGrandTotal) > 0.01
    ) {
      return fail(400, {
        error: "creditPaid and moneyPaid must add up to the grand total"
      });
    }

    // Credit is always recorded and deducted; only the money part is deferred
    const recordedCreditPaid = parsedCreditPaid;
    const recordedMoneyPaid = isDeferredCardPayment ? 0 : parsedMoneyPaid;

    console.log('isDeferredCardPayment:', isDeferredCardPayment, {
      earliestPossibleDate,
      firstScheduleDate: scheduleDates[0],
      remainingAfterCredit,
      recordedCreditPaid,
      recordedMoneyPaid,
    });

    let orderId;
    let processOrderResults = [];   // one entry per generated date
    let addressId;
    let cartItems = [];
    let hasPackages = false;        // set once the cart items are loaded in the transaction
    let creditDeductionResult = { deducted: 0, newBalance: null };
    let creditLimitBonusResult = { applied: false };
    let couponInfo = null;          // set once the coupon has been verified + claimed in the transaction

    // A process order is confirmed only when its date IS the earliest possible date AND
    //   - the order is immediate-finalize (isFinalizeImdt = 1), OR
    //   - the cart has no packages (additional items only)
    const computeIsConfirmed = (dateIso) =>
      (!!isFinalizeImdt || !hasPackages) &&
        !!earliestPossibleDate &&
        toDateStr(dateIso) === earliestPossibleDate
        ? 1
        : 0;

    let released = false;
    const releaseConnection = (connection) => {
      if (!released && connection) {
        released = true;
        connection.release();
      }
    };

    const ITEMS_UNAVAILABLE_SENTINEL = Symbol('ITEMS_UNAVAILABLE');

    collectionofficer.getConnection((err, connection) => {
      if (err) {
        console.error('Error getting database connection:', err);
        res.status(500).json({ error: "Database connection error" });
        return resolve();
      }

      connection.beginTransaction((err) => {
        if (err) {
          console.error('Error starting transaction:', err);
          releaseConnection(connection);
          res.status(500).json({ error: "Transaction start error" });
          return resolve();
        }

        console.log('Transaction started');

        CartDao.validateCart(cartId, userId)
          .then((cartExists) => {
            if (!cartExists) {
              throw new Error("Cart not found or doesn't belong to user");
            }
            return CartDao.checkCartItemsAvailability(cartId);
          })
          .then((availability) => {
            if (availability.hasUnavailableItems) {
              console.log('Order not placed — some cart items are no longer available:', availability);
              return ITEMS_UNAVAILABLE_SENTINEL;
            }
            return CartDao.getCartItems(cartId);
          })
          .then((itemsOrSentinel) => {
            if (itemsOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }

            cartItems = itemsOrSentinel;
            console.log('Retrieved cart items from backend:', cartItems.length);

            if (!cartItems || cartItems.length === 0) {
              throw new Error("Cart is empty. Cannot create order.");
            }

            hasPackages = cartItems.some((item) => item.itemType === 'package');

            const orderData = {
              userId,
              orderApp,
              delivaryMethod: deliveryMethod,
              centerId: centerId || null,
              buildingType: deliveryMethod === 'home' ? buildingType : null,
              title, fullName,
              phonecode1: phoneCode1, phone1,
              phonecode2: phoneCode2, phone2,
              sheduleType: scheduleType || null,
              sheduleTime: timeSlot || null,
              validityPeriod: validPeriod ? parseInt(validPeriod, 10) : null,
              selectedDays: selectedDays || null,
              isPackage: hasPackages ? 1 : 0,
              latitude: geoLatitude ? parseFloat(geoLatitude) : null,
              longitude: geoLongitude ? parseFloat(geoLongitude) : null,
              companycenterId: parseInt(companycenterId) || null,
              isFinalizeImdt: isFinalizeImdt ? 1 : 0
            };

            console.log('Final orderData being sent:', orderData);
            return CartDao.createOrderWithTransaction(connection, orderData);
          })
          .then((newOrderIdOrSentinel) => {
            if (newOrderIdOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }
            if (!newOrderIdOrSentinel) {
              throw new Error("Failed to create order");
            }
            orderId = newOrderIdOrSentinel;
            console.log('Order created with ID:', orderId);

            if (deliveryMethod === 'home') {
              const addressData = {
                buildingNo, buildingName,
                unitNo: flatNumber, floorNo: floorNumber,
                houseNo, streetName: street, city: cityName,
                saveAs: saveAs || null
              };
              return CartDao.createOrderAddressWithTransaction(
                connection, orderId, addressData, buildingType
              );
            } else {
              console.log('Skipping address creation for pickup delivery');
              return Promise.resolve(null);
            }
          })
          .then((newAddressIdOrSentinel) => {
            if (newAddressIdOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }

            addressId = newAddressIdOrSentinel;
            if (addressId) {
              console.log('Order address created with ID:', addressId);
            }

            // ------------------------------------------------------------
            // Verify + claim the coupon INSIDE the transaction.
            // The coupon row is locked and every rule is re-checked against the
            // live data, so a coupon that was fine at "Apply" time but is used up
            // (or already used by this user) by now is rejected here.
            // Vouchers also get usedCount + 1 (guarded by usedCount < allowCount).
            // A throw rolls everything back, including the increment.
            // ------------------------------------------------------------
            if (!isCoupon) return null;

            return CartDao.getCartCouponTotalsDao(cartId).then((cartTotals) =>
              CartDao.reserveCouponWithTransaction(connection, {
                couponCode: String(couponCode).trim(),
                userId,
                deliveryMethod,
                hasPackages,   // needed for "Package Only" coupons
                cartTotals,    // needed for the Fixed Amount vs order total rule
              })
            ).then((info) => {
              couponInfo = info;
              console.log('Coupon verified and reserved:', couponInfo);
            });
          })
          .then((sentinelOrVoid) => {
            if (sentinelOrVoid === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }

            // ------------------------------------------------------------
            // FIX: the coupon applies to the FIRST (paying) order only.
            // Later recurring rows must not carry its effect in total /
            // fullTotal / discount / deliveryCharge.
            //   - amount coupons (Percentage / Fixed Amount): add the coupon
            //     value back to fullTotal and take it out of discount.
            //   - Free Delivery: the client sent deliveryCharge = 0, so look up
            //     the real charge and put it back on fullTotal + total.
            // NOTE: assumes `discountAmount` from the client INCLUDES the coupon
            // discount. Check one recurring order in the DB to confirm.
            // ------------------------------------------------------------
            const couponIsFreeDelivery = !!couponInfo && couponInfo.type === 'Free Delivery';
            const couponDiscountAmt =
              couponInfo && !couponIsFreeDelivery ? (parseFloat(couponValue) || 0) : 0;

            const needsDeliveryRestore =
              isRecurring && couponIsFreeDelivery && deliveryMethod === 'home';

            return (needsDeliveryRestore
              ? getCityDeliveryCharge(connection, cityName)
              : Promise.resolve(0)
            ).then((restoredDeliveryCharge) => {

              // ONE processorders row per generated schedule date,
              // sequentially inside the same transaction.
              const baseProcessOrderData = {
                orderId,
                paymentMethod,
                // Card chosen, date ≠ earliest possible date -> nothing is charged now, amount is 0
                amount: isDeferredCardPayment ? 0 : parseFloat(grandTotal),
                creditPaid: recordedCreditPaid,
                moneyPaid: recordedMoneyPaid,
                isDeferredCardPayment,
                status: 'Ordered',
                isPaid: 0,
                // Coupon fields come from the verified coupon, not from the client
                isCoupon: couponInfo ? 1 : 0,
                couponType: couponInfo ? couponInfo.type : null,
                couponValue: couponInfo ? (parseFloat(couponValue) || 0) : 0,
                total: parseFloat(grandTotal) + parseFloat(discountAmount) || 0,
                fullTotal: parseFloat(grandTotal) || 0,
                discount: parseFloat(discountAmount) || 0,
                deliveryCharge: parseFloat(deliveryCharge) || 0,
              };

              return scheduleDates.reduce((chain, dateIso, index) => {
                return chain.then(() => {
                  // One Time: the only order pays. Recurring: only the first pays now.
                  const isPayingOrder = !isRecurring || index === 0;

                  const isConfirmed = computeIsConfirmed(dateIso);

                  const processOrderData = {
                    ...baseProcessOrderData,
                    // Later recurring orders carry no payment, amount 0 and NO coupon:
                    // the coupon is valid for the first order only
                    ...(isPayingOrder
                      ? {}
                      : {
                          amount: 0,
                          creditPaid: 0,
                          moneyPaid: 0,
                          isCoupon: 0,
                          couponType: null,
                          couponValue: 0,
                          // FIX: undo the coupon's effect on the stored totals
                          total:
                            (parseFloat(grandTotal) + parseFloat(discountAmount) || 0) +
                            (needsDeliveryRestore ? restoredDeliveryCharge : 0),
                          fullTotal:
                            (parseFloat(grandTotal) || 0) +
                            couponDiscountAmt +
                            (needsDeliveryRestore ? restoredDeliveryCharge : 0),
                          discount: Math.max(
                            (parseFloat(discountAmount) || 0) - couponDiscountAmt,
                            0
                          ),
                          deliveryCharge: needsDeliveryRestore
                            ? restoredDeliveryCharge
                            : parseFloat(deliveryCharge) || 0,
                        }),
                    // The coupon is redeemed once, on the paying (first) order only
                    couponId: isPayingOrder && couponInfo ? couponInfo.couponId : null,
                    isPayingOrder,
                    isConfirmed,
                    sheduleDate: dateIso, // "YYYY-MM-DD", no timezone shifting
                  };

                  return CartDao.createProcessOrderWithTransaction(connection, processOrderData)
                    .then((po) => {
                      processOrderResults.push(po);
                      console.log(
                        `Process order created for ${dateIso} (paying: ${isPayingOrder}, confirmed: ${isConfirmed}, couponId: ${processOrderData.couponId}) — insertId: ${po.insertId}, invNo: ${po.invNo}`
                      );
                    });
                });
              }, Promise.resolve());
            });
          })
          .then((sentinelOrVoid) => {
            if (sentinelOrVoid === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }

            // Save order items for EACH generated process order.
            return processOrderResults.reduce((chain, po) => {
              return chain.then(() =>
                CartDao.saveOrderItemsWithTransaction(
                  connection, orderId, po.insertId, cartItems
                )
              );
            }, Promise.resolve());
          })
          .then((sentinelOrVoid) => {
            if (sentinelOrVoid === ITEMS_UNAVAILABLE_SENTINEL) {
              return ITEMS_UNAVAILABLE_SENTINEL;
            }

            console.log(`Order items saved for all ${processOrderResults.length} process order(s)`);

            // Credit is deducted ONCE, using the credit actually paid at order time.
            // This includes credit + deferred card orders (only the card part is deferred).
            return CartDao.applyCreditLimitBonusIfEligible(connection, userId)
              .then((bonusResult) => {
                creditLimitBonusResult = bonusResult;
                console.log('Credit limit bonus check result:', creditLimitBonusResult);
                return CartDao.deductUserCreditWithTransaction(connection, userId, recordedCreditPaid);
              });
          })
          .then((deductionResultOrSentinel) => {
            if (deductionResultOrSentinel === ITEMS_UNAVAILABLE_SENTINEL) {
              connection.rollback(() => {
                releaseConnection(connection);
                res.status(409).json({
                  status: false,
                  code: "ITEMS_UNAVAILABLE",
                  error: "Some Items No Longer Available!",
                });
                resolve();
              });
              return;
            }

            creditDeductionResult = deductionResultOrSentinel;
            console.log('Credit deduction result:', creditDeductionResult);

            connection.commit((commitErr) => {
              if (commitErr) {
                console.error('Error committing transaction:', commitErr);
                connection.rollback(() => {
                  console.log('Transaction rolled back due to commit error');
                  releaseConnection(connection);
                  res.status(500).json({ error: "Transaction commit failed" });
                  resolve();
                });
                return;
              }

              console.log('Transaction committed successfully');
              releaseConnection(connection);

              CartDao.clearCart(cartId)
                .then((cartCleared) => {
                  if (cartCleared) {
                    console.log(`Cart ${cartId} cleared successfully`);
                  } else {
                    console.warn(`Cart ${cartId} was not found or already cleared`);
                  }
                })
                .catch((cartError) => {
                  console.warn('Warning: Could not clear cart:', cartError);
                })
                .finally(() => {
                  const primaryProcessOrder = processOrderResults[0];

                  console.log("Order creation success", {
                    orderId,
                    processOrderIds: processOrderResults.map((p) => p.insertId),
                    scheduleDateCount: processOrderResults.length,
                    userId,
                    isDeferredCardPayment,
                    creditPaid: recordedCreditPaid,
                    newCreditBalance: creditDeductionResult.newBalance,
                    creditLimitBonusApplied: creditLimitBonusResult.applied,
                    creditLimitBonusTier: creditLimitBonusResult.tier,
                    couponId: couponInfo ? couponInfo.couponId : null
                  });

                  res.status(201).json({
                    status: true,
                    message: "Order created successfully",
                    orderId: orderId,
                    processOrderId: primaryProcessOrder?.insertId,   // backward-compat
                    invNo: primaryProcessOrder?.invNo,               // used by the order SMS on the frontend
                    data: {
                      orderId,
                      // all process orders, one per scheduled date
                      processOrders: processOrderResults.map((po, idx) => ({
                        processOrderId: po.insertId,
                        invoiceNumber: po.invNo,
                        qrCodeUrl: po.qrCodeUrl,
                        sheduleDate: scheduleDates[idx],
                        isPayingOrder: !isRecurring || idx === 0,
                        isConfirmed: computeIsConfirmed(scheduleDates[idx]) === 1,
                      })),
                      // backward-compat fields (first schedule date)
                      processOrderId: primaryProcessOrder?.insertId,
                      invoiceNumber: primaryProcessOrder?.invNo,
                      qrCodeUrl: primaryProcessOrder?.qrCodeUrl,
                      total: grandTotal,
                      status: 'Ordered',
                      isDeferredCardPayment,
                      creditPaid: recordedCreditPaid,
                      moneyPaid: recordedMoneyPaid,
                      newCreditBalance: creditDeductionResult.newBalance
                    }
                  });
                  resolve();
                });
            });
          })
          .catch((error) => {
            console.error("Error in createOrder transaction:", error);

            connection.rollback(() => {
              console.log('Transaction rolled back due to error');
              releaseConnection(connection);

              if (error.isCouponError) {
                // coupon not usable at order time (used up, already used, expired...)
                res.status(400).json({
                  status: false,
                  code: error.code || "COUPON_UNAVAILABLE",
                  error: error.message,
                  message: error.message,
                });
              } else if (error.message === "Cart not found or doesn't belong to user") {
                res.status(404).json({ error: error.message });
              } else if (error.message === "Cart is empty. Cannot create order.") {
                res.status(400).json({ error: error.message });
              } else if (error.message === "Insufficient credit balance") {
                res.status(400).json({ error: error.message });
              } else {
                res.status(500).json({
                  error: "An unexpected error occurred while creating order",
                  message: process.env.NODE_ENV === 'development' ? error.message : undefined
                });
              }
              resolve();
            });
          });
      });
    });
  });
};

exports.getPickupCenters = async (req, res) => {
  try {
    const centers = await CartDao.getPickupCenters();

    if (!centers || centers.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No pickup centers found',
        data: []
      });
    }

    const formattedCenters = centers.map(center => ({
      id: center.centerId,
      name: center.centerName,
      longitude: parseFloat(center.longitude),
      latitude: parseFloat(center.latitude),
      city: center.city,
      district: center.district,
      province: center.province,
      country: center.country,
      label: `${center.centerName} - ${center.city}`,
      value: center.centerId.toString()
    }));

    res.status(200).json({
      success: true,
      message: 'Pickup centers retrieved successfully',
      data: formattedCenters,
      count: formattedCenters.length
    });

  } catch (error) {
    console.error('Error in getPickupCenters controller:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error while fetching pickup centers',
      error: error.message
    });
  }
};

exports.getNearestCities = async (req, res) => {
  try {
    const cities = await CartDao.getNearestCitiesDao();

    res.status(200).json({
      success: true,
      message: 'Cities retrieved successfully',
      count: cities.length,
      data: cities
    });

  } catch (error) {
    console.error('Error in getNearestCities:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
};

exports.getCashPaymentLimit = async (req, res) => {
  try {
    const { userId } = req.user;

    const [totalCompletedAmount, baseCreditLimit] = await Promise.all([
      CartDao.getUserCompletedOrdersTotal(collectionofficer, userId),
      CartDao.getUserCreditLimit(collectionofficer, userId),
    ]);

    // Same tier logic as applyCreditLimitBonusIfEligible
    const tier = CartDao.resolveCreditLimitTier(totalCompletedAmount);
    const bonus = CartDao.resolveBonusForTier(tier);
    const cashPaymentLimit = baseCreditLimit + bonus;

    res.status(200).json({
      status: true,
      message: 'Cash payment limit retrieved successfully',
      data: {
        totalCompletedOrdersAmount: totalCompletedAmount,
        baseCreditLimit,
        tier,
        bonus,
        cashPaymentLimit,
      },
    });
  } catch (error) {
    console.error('Error in getCashPaymentLimit:', error);
    res.status(500).json({
      status: false,
      message: 'Internal server error while calculating cash payment limit',
      error: error.message,
    });
  }
};