const RetailOrderDao = require("../dao/RetailOrder-dao");
const athDao = require("../dao/Auth-dao");
const ValidateSchema = require("../validations/order-validation");
const paymentGatewayFactory = require("../services/payment/payment.factory");
const PGdao = require("../dao/Paymentgateway-dao");
const { getLocalDateString, formatDay } = require("../utils/coupon-date");

exports.getRetailCart = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);
  try {
    const { userId } = req.user;
    const product = await RetailOrderDao.getRetailCartDao(userId);

    console.log("Product found:", product);

    res.status(200).json({
      status: true,
      message: "Product count found.",
      product
      // productCount: productCount
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during retrieval." });
  }
};

exports.getRetailOrderHistory = async (req, res) => {
  try {
    const { userId } = req.user;
    const filter = req.query.filter || 'this-week';
    const scheduleType = req.query.scheduleType || 'one-time';
    const page = parseInt(req.query.page || '1', 10);
    const limit = parseInt(req.query.limit || '10', 10);

    if (!['one-time', 'recurring'].includes(scheduleType)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid scheduleType parameter. Use one-time or recurring.',
      });
    }

    // Basic guards
    if (isNaN(page) || page < 1) return res.status(400).json({ status: false, message: 'Invalid page parameter.' });
    if (isNaN(limit) || limit < 1) return res.status(400).json({ status: false, message: 'Invalid limit parameter.' });

    console.log(`Fetching order history — userId: ${userId}, scheduleType: ${scheduleType}, filter: ${filter}, page: ${page}, limit: ${limit}`);

    const result = await RetailOrderDao.getRetailOrderHistoryDao(userId, filter, scheduleType, page, limit);

    res.status(200).json({
      status: true,
      message: 'Order history fetched successfully.',
      orderHistory: result.orders,
      pagination: result.pagination,
    });
  } catch (err) {
    console.error('Error fetching order history:', err);
    res.status(500).json({
      status: false,
      message: 'Failed to fetch order history.',
    });
  }
};

exports.getRecurringOrderDetails = async (req, res) => {
  try {
    const { userId } = req.user;
    const { processOrderId } = req.params;

    if (!processOrderId || Number.isNaN(Number(processOrderId))) {
      return res.status(400).json({
        status: false,
        message: 'Invalid recurring order ID.',
      });
    }

    const result = await RetailOrderDao.getRecurringOrderDetailsDao(
      userId,
      Number(processOrderId),
    );

    const previousOrders =
      await RetailOrderDao.getRecurringScheduledPreviousOrdersDao(
        userId,
        result.sourceOrderId,
      );

    // true if pause dates are already saved for this order
    const pausedFlag = await RetailOrderDao.hasPausedDates(
      result.header.orderId,
    );

    const nextOrderDate = await RetailOrderDao.getNextOrderDateDao(result.header.orderId);

    return res.status(200).json({
      status: true,
      message: 'Recurring order details fetched successfully.',
      recurringOrder: {
        ...result.header,
        hasPausedDates: pausedFlag,
        nextOrderDate,
      },
      orders: previousOrders,
    });
  } catch (err) {
    console.error('Error fetching recurring order details:', err);
    return res.status(404).json({
      status: false,
      message: err.message || 'Recurring order not found.',
    });
  }
};

exports.getOrderComplaint = async (req, res) => {
  try {
    const { userId } = req.user;
    const { orderId } = req.params;

    const c = await RetailOrderDao.getOrderComplaintDao(userId, orderId);
    if (!c) {
      return res.status(404).json({ status: false, message: "No complaint found for this order." });
    }
    const images = await RetailOrderDao.getComplaintImagesDao(c.id);

    res.status(200).json({
      status: true,
      data: {
        id: c.id,
        refId: c.refId,
        category: c.category || "Complain about my order",
        description: c.complain,
        reply: c.reply,
        status: c.status,
        replyTime: c.replyTime,
        createdAt: c.createdAt,
        images,
      },
    });
  } catch (err) {
    console.error("Error fetching order complaint:", err);
    res.status(500).json({ status: false, message: "Failed to fetch complaint." });
  }
};

exports.getRetailCart = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);
  try {
    const { userId } = req.user;
    const product = await RetailOrderDao.getRetailCartDao(userId);

    console.log("Product found:", product);

    res.status(200).json({
      status: true,
      message: "Product count found.",
      product
      // productCount: productCount
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during retrieval." });
  }
};

exports.getLastOrderAddress = async (req, res) => {
  try {
    const userId = req.user.userId;

    if (!userId) {
      return res.status(401).json({
        status: false,
        message: 'User not authenticated'
      });
    }

    // Fetch last order address
    const lastAddress = await RetailOrderDao.getLastAddress(userId);

    if (!lastAddress) {
      return res.status(200).json({
        status: false,
        message: 'No previous order address found',
        hasAddress: false
      });
    }

    // Check if address data exists (not just user data)
    const hasAddressData = lastAddress.buildingType && (
      (lastAddress.buildingType === 'Apartment' && (lastAddress.buildingNo || lastAddress.buildingName)) ||
      (lastAddress.buildingType === 'House' && lastAddress.houseNo) ||
      lastAddress.streetName ||
      lastAddress.city
    );

    if (!hasAddressData) {
      return res.status(200).json({
        status: false,
        message: 'No previous order address found',
        hasAddress: false
      });
    }

    console.log('address', lastAddress);

    return res.status(200).json({
      status: true,
      message: 'Last order address retrieved successfully',
      hasAddress: true,
      result: lastAddress
    });

  } catch (error) {
    console.error('Error fetching last order address:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error',
      hasAddress: false,
      error: error.message
    });
  }
};

exports.getRecentOrderAddress = async (req, res) => {
  try {
    const userId = req.user.userId;

    if (!userId) {
      return res.status(401).json({
        status: false,
        message: 'User not authenticated',
      });
    }

    const recentAddress = await RetailOrderDao.getLatestOrderAddress(userId);

    console.log('Recent order address:', recentAddress);

    if (!recentAddress) {
      return res.status(200).json({
        status: false,
        message: 'No previous home-delivery order found for this user',
        hasAddress: false,
      });
    }

    return res.status(200).json({
      status: true,
      message: 'Recent order address retrieved successfully',
      hasAddress: true,
      result: recentAddress,
    });
  } catch (error) {
    console.error('Error fetching recent order address:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error',
      hasAddress: false,
      error: error.message,
    });
  }
};

exports.postCheckOutData = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log("Endpoint hit:", fullUrl);

  try {
    const { userId } = req.user;
    const formData = req.body;
    console.log("Received form data:", formData);

    let homedeliveryId = null;

    if (formData.deliveryMethod === 'home') {
      // Insert address and get homedeliveryId
      const homeDeliveryResult = await RetailOrderDao.insertHomeDeliveryDetails({
        buildingType: formData.buildingType,
        houseNo: formData.houseNumber,
        street: formData.streetName,
        city: formData.cityName,
        buildingName: formData.buildingName,
        flatNo: formData.flatNumber,
        floorNo: formData.floorNumber,
        buildingNo: formData.buildingNumber
      });
      homedeliveryId = homeDeliveryResult.insertId;
    }

    // Prepare retail order data
    const retailOrderData = {
      userId,
      fullName: formData.fullName,
      deliveryMethod: formData.deliveryMethod,
      centerId: formData.centerId || null,
      homedeliveryId,
      title: formData.title,
      phonecode1: formData.phoneCode1,
      phone1: formData.phone1,
      phonecode2: formData.phoneCode2,
      phone2: formData.phone2,
      scheduleType: formData.scheduleType,
      scheduleDate: formData.deliveryDate,
      scheduleTime: formData.timeSlot
    };
    console.log('this is retail', retailOrderData);

    await RetailOrderDao.insertRetailOrder(retailOrderData);

    res.status(200).json({
      status: true,
      message: "Form data updated successfully.",
    });
  } catch (err) {
    console.error("Error updating checkout form:", err);
    res.status(500).json({ error: "An error occurred while updating the form." });
  }
};

exports.getRetailOrderById = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { userId } = req.user;
    console.log("Received orderId:", orderId, "for userId:", userId); // Debug log

    const order = await RetailOrderDao.getRetailOrderByIdDao(orderId, userId);

    res.status(200).json({
      status: true,
      message: "Order fetched successfully.",
      order,
    });
  } catch (err) {
    console.error("Error fetching order for orderId:", req.params.orderId, err);
    res.status(500).json({
      status: false,
      message: "Failed to fetch order.",
    });
  }
};

exports.getOrderPackages = async (req, res) => {
  try {
    const { orderId } = req.params;

    const packages = await RetailOrderDao.getOrderPackageDetailsDao(orderId);

    res.json({
      status: true,
      message: "Packages fetched successfully",
      data: packages
    });
  } catch (error) {
    console.error('Error in getPackagesByOrderId:', error);
    res.status(500).json({
      status: false,
      message: error?.toString() || 'Unknown server error'
    });
  }
};

exports.getRetailOrderInvoiceByOrderId = async (req, res) => {
  try {
    const { orderId } = req.params; // Changed from orderId to processOrderId for clarity
    const { userId } = req.user;

    const processOrderId = orderId;

    console.log("Fetching invoice for processOrderId:", processOrderId, "for userId:", userId);

    const invoice = await RetailOrderDao.getRetailOrderInvoiceByOrderIdDao(processOrderId, userId);

    console.log('Invoice details:', invoice);

    if (!invoice) {
      return res.status(404).json({
        status: false,
        message: "Invoice not found for this order or you don't have permission to view it.",
      });
    }

    res.status(200).json({
      status: true,
      message: "Invoice fetched successfully.",
      invoice,
    });
  } catch (err) {
    console.error("Error fetching invoice for processOrderId:", req.params.processOrderId, err);
    res.status(500).json({
      status: false,
      message: "Failed to fetch invoice.",
      error: process.env.NODE_ENV === 'development' ? err.toString() : undefined
    });
  }
};

exports.getOrderAdditionalItems = async (req, res) => {
  try {
    const { orderId } = req.params;

    const additionalItems = await RetailOrderDao.getOrderAdditionalItemsDao(orderId);

    res.json({
      status: true,
      message: "Additional items fetched successfully",
      data: additionalItems
    });

    console.log("getOrderAdditionalItems executed for orderId:", orderId);
    console.log("Additional items:", additionalItems);
  } catch (error) {
    console.error('Error in getOrderAdditionalItems:', error);
    res.status(500).json({
      status: false,
      message: error?.toString() || 'Unknown server error'
    });
  }
};

const BUSINESS_TZ = "Asia/Colombo";

exports.checkCouponAvalability = async (req, res) => {
  try {
    const { userId } = req.user;
    const { coupon, deliveryMethod } =
      await ValidateSchema.couponValidationSchema.validateAsync(req.body);

    let discount = 0;

    const formatPrice = (price) =>
      parseFloat(price).toLocaleString('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
      });

    const formatPriceLimit = (price) =>
      Number(price).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });

    const fail = (status, message, extra = {}) =>
      res.status(status).json({ status: false, message, discount, ...extra });

    const couponData = await RetailOrderDao.getCouponDetailsDao(coupon);

    if (!couponData) return fail(404, "Coupon not found.");

    if (couponData.status === 'Disabled') {
      return fail(400, "This coupon isn't available right now.");
    }

    const isFreeDeliveryCoupon =
      couponData.type === 'Free Delivery' || couponData.type === 'Free Delivary';

    if (isFreeDeliveryCoupon && String(deliveryMethod || '').toLowerCase() === 'pickup') {
      return fail(400, "Delivery-free coupons cannot be applied to In-store Pickup orders.");
    }

    const today = getLocalDateString(BUSINESS_TZ);
    if (couponData.startDay && today < couponData.startDay) {
      return fail(400, `This coupon will be valid from ${formatDay(couponData.startDay)}`);
    }
    if (couponData.endDay && today > couponData.endDay) {
      return fail(400, `This coupon has expired on ${formatDay(couponData.endDay)}`);
    }

    const cartPackage = await athDao.getCartPackageInfoDao(userId);
    const items = await athDao.getCartAdditionalInfoDao(userId);

    const packagePrice = parseFloat(cartPackage.price) || 0;
    const packageCount = Number(cartPackage.count) || 0;
    const itemsPrice = parseFloat(items.price) || 0;
    const cartTotal = packagePrice + itemsPrice;

    const isPackageOnly = couponData.applicatedTo === 'Package Only';
    if (isPackageOnly && packageCount <= 0) {
      return fail(400, "Valid only for orders containing at least one package.");
    }
    const applicableAmount = isPackageOnly ? packagePrice : cartTotal;

    const usage = await RetailOrderDao.getCouponUsageDao(couponData.id, userId);

    if (couponData.category === 'Promos') {
      if (usage.userUsed > 0) return fail(400, "You have already used this promo coupon.");
    } else if (couponData.category === 'Vouchers') {
      if ((Number(couponData.usedCount) || 0) >= (Number(couponData.allowCount) || 0)) {
        return fail(400, "The coupon has already reached its maximum number of uses.");
      }
      if (usage.userUsed > 0) return fail(400, "You have already redeemed this voucher.");
    } else if (couponData.category === 'Giveaway') {
      if (usage.userUsed > 0) {
        return fail(400, "You have already used this voucher.");
      }
      if ((Number(couponData.usedCount) || 0) > 0) {
        return fail(400, "The coupon has already reached its maximum number of uses.");
      }
    }

    const isPercentage = couponData.type === 'Percentage';
    const isFixedAmount = couponData.type === 'Fixed Amount';

    if (!isPercentage && !isFixedAmount && !isFreeDeliveryCoupon) {
      return fail(400, "Invalid coupon type.");
    }

    if (Number(couponData.checkLimit) === 1 && cartTotal < Number(couponData.priceLimit)) {
      return fail(
        400,
        `This coupon is valid for minimum purchase of Rs. ${formatPriceLimit(couponData.priceLimit)}`
      );
    }

    if (isPercentage) {
      discount = applicableAmount * (Number(couponData.percentage) || 0) / 100;
    } else if (isFixedAmount) {
      const fixDiscount = Number(couponData.fixDiscount) || 0;
      if (fixDiscount >= applicableAmount) {
        return fail(
          400,
          isPackageOnly
            ? "Package total must be greater than the voucher value."
            : "Order total must be greater than the Promo Coupon or Voucher value.",
          { discount: 0 }
        );
      }
      discount = fixDiscount;
    }

    return res.status(200).json({
      status: true,
      message: "Coupon is valid.",
      discount: formatPrice(discount),
      type: couponData.type,
      percentage: isPercentage ? Number(couponData.percentage) || 0 : null,
    });
  } catch (err) {
    console.error("Error checking coupon availability:", err);
    return res.status(500).json({ status: false, message: "Invalid coupon code" });
  }
};
exports.getSavedAddresses = async (req, res) => {
  try {
    const userId = req.user.userId;

    if (!userId) {
      return res.status(401).json({
        status: false,
        message: "User not authenticated",
      });
    }

    const addresses = await RetailOrderDao.getSavedAddressesByCustomerId(userId);

    if (!addresses || addresses.length === 0) {
      return res.status(200).json({
        status: false,
        message: "No saved addresses found",
        hasAddress: false,
      });
    }

    return res.status(200).json({
      status: true,
      message: "Saved addresses retrieved successfully",
      hasAddress: true,
      result: addresses,
    });
  } catch (error) {
    console.error("Error fetching saved addresses:", error);
    return res.status(500).json({
      status: false,
      message: "Internal server error",
      hasAddress: false,
      error: error.message,
    });
  }
};

exports.getAvailableCoupons = async (req, res) => {
  try {
    const { userId } = req.user;
    const deliveryMethod = String(req.query.deliveryMethod || 'home').toLowerCase();

    const today = getLocalDateString(BUSINESS_TZ);

    const [promos, usedIds, cartPackage, items] = await Promise.all([
      RetailOrderDao.getAvailablePromosDao(today),
      RetailOrderDao.getUserUsedCouponIdsDao(userId),
      athDao.getCartPackageInfoDao(userId),
      athDao.getCartAdditionalInfoDao(userId),
    ]);

    const packagePrice = parseFloat(cartPackage.price) || 0;
    const packageCount = Number(cartPackage.count) || 0;
    const cartTotal = packagePrice + (parseFloat(items.price) || 0);
    const usedSet = new Set(usedIds);

    const money = (n) =>
      Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

    const coupons = promos
      .filter((c) => {
        if (usedSet.has(c.id)) return false;

        const isFreeDelivery = c.type === 'Free Delivery' || c.type === 'Free Delivary';
        if (isFreeDelivery && deliveryMethod === 'pickup') return false;

        if (c.applicatedTo === 'Package Only' && packageCount <= 0) return false;

        if (Number(c.checkLimit) === 1 && cartTotal < Number(c.priceLimit)) return false;

        if (c.type === 'Fixed Amount') {
          const base = c.applicatedTo === 'Package Only' ? packagePrice : cartTotal;
          if ((Number(c.fixDiscount) || 0) >= base) return false;
        }
        return true;
      })
      .map((c) => {
        const isFreeDelivery = c.type === 'Free Delivery' || c.type === 'Free Delivary';
        let label = '';
        if (c.type === 'Percentage') label = `${Number(c.percentage) || 0}% OFF`;
        else if (c.type === 'Fixed Amount') label = `Rs. ${money(c.fixDiscount)} OFF`;
        else if (isFreeDelivery) label = 'Free Delivery';

        return {
          code: c.code,
          type: isFreeDelivery ? 'Free Delivery' : c.type,
          label,
          percentage: c.type === 'Percentage' ? Number(c.percentage) || 0 : null,
          endDay: c.endDay || null,
        };
      });

    return res.status(200).json({ status: true, data: coupons });
  } catch (err) {
    console.error("Error fetching available coupons:", err);
    return res.status(500).json({ status: false, message: "Failed to load coupons." });
  }
};

exports.getOrderConfirmation = async (req, res) => {
  try {
    const userId = req.user.userId;
    const processOrderId = req.params.processedOrderId;
    const buyerType = req.user.buyerType

    console.log("Fetching order confirmation for processOrderId:", processOrderId, "for userId:", userId);

    const data = await RetailOrderDao.getOrderConfirmationDao(processOrderId, userId, buyerType);

    if (!data) {
      return res.status(404).json({ status: false, message: "Order not found" });
    }

    return res.status(200).json({ status: true, data });
  } catch (err) {
    console.error("Error in getOrderConfirmation:", err);
    return res
      .status(500)
      .json({ status: false, message: "Failed to load order confirmation" });
  }
};

exports.getPendingConfirmationOrder = async (req, res) => {
  try {
    const { userId, buyerType } = req.user;
    console.log("Fetching pending confirmation order for userId:", userId, "with buyerType:", buyerType);
    const data = await RetailOrderDao.getPendingConfirmationOrderDao(
      userId,
      buyerType
    );

    return res.status(200).json({ status: true, data });
  } catch (err) {
    console.error("Error in getPendingConfirmationOrder:", err);
    return res
      .status(500)
      .json({ status: false, message: "Failed to check pending confirmations" });
  }
};

const sendSubscriptionDeliveryError = (res, err, fallbackMessage) => {
  const known = {
    NOT_FOUND: [404, "Order not found"],
    ALREADY_CONFIRMED: [409, "Order already confirmed"],
    ALREADY_CANCELLED: [409, "Order is already cancelled"],
    NOT_CONFIRMABLE: [409, "This order can no longer be confirmed"],
  }[err?.code];
  if (known) return res.status(known[0]).json({ status: false, code: err.code, message: known[1] });
  console.error("[Subscription Delivery]", fallbackMessage, err);
  return res.status(500).json({ status: false, message: fallbackMessage });
};

exports.getSubscriptionDeliveryConfirmation = async (req, res) => {
  try {
    const { userId, buyerType } = req.user;
    const { orderId, sheduleDate } = req.params;
    const data = await RetailOrderDao.getSubscriptionDeliveryConfirmationDao({
      orderId,
      sheduleDate,
      userId,
      buyerType,
    });
    if (!data) return res.status(404).json({ status: false, message: "Order not found" });
    return res.status(200).json({ status: true, data });
  } catch (err) {
    return sendSubscriptionDeliveryError(res, err, "Failed to load order confirmation");
  }
};

exports.confirmSubscriptionDelivery = async (req, res) => {
  try {
    const { userId } = req.user;
    const { orderId, sheduleDate } = req.params;
    const data = await RetailOrderDao.saveSubscriptionDeliveryDao({ orderId, sheduleDate, userId, confirmed: true });
    return res.status(200).json({ status: true, data });
  } catch (err) {
    return sendSubscriptionDeliveryError(res, err, "Failed to confirm order");
  }
};

exports.cancelSubscriptionDelivery = async (req, res) => {
  try {
    const { userId } = req.user;
    const { orderId, sheduleDate } = req.params;
    const data = await RetailOrderDao.saveSubscriptionDeliveryDao({ orderId, sheduleDate, userId, confirmed: false });
    return res.status(200).json({ status: true, data });
  } catch (err) {
    return sendSubscriptionDeliveryError(res, err, "Failed to cancel order");
  }
};

exports.confirmOrderConfirmation = async (req, res) => {
  try {
    const userId = req.user.userId;
    const processOrderId = req.params.processedOrderId;
    console.log("[Order Confirmation] Request received:", {
      processOrderId,
      userId,
    });

    const data = await RetailOrderDao.getOrderConfirmationDao(processOrderId, userId);
    if (!data) return res.status(404).json({ status: false, message: "Order not found" });

    if (data.isConfirmed) {
      return res.status(409).json({ status: false, message: "Order already confirmed" });
    }

    if (data.summary.paymentType === "PREPAID") {
      await RetailOrderDao.confirmSubscriptionDeliveryDao({ processOrderId, userId });
      return res.json({ status: true, data: { confirmed: true } });
    }

    const { total, creditApplied = 0, paymentType } = data.summary;

    const amountDue = data.summary.chargeAmount ?? Math.max(total - creditApplied, 0);
    const isCardFlow = ["CARD", "CARD_CREDIT"].includes(paymentType) && amountDue > 0;
    console.log("[Order Confirmation] Payment decision:", {
      processOrderId,
      paymentType,
      total,
      creditApplied,
      amountDue,
      isCardFlow,
    });

    if (isCardFlow) {
      const userProfile = (await PGdao.getUserProfile(userId)) || {};
      const customer = {
        firstName: userProfile.firstName || "Customer",
        lastName: userProfile.lastName || "",
        email: userProfile.email || "customer@govimart.lk",
        phone: userProfile.phoneNumber || "",
      };

      const strategy = paymentGatewayFactory.getGateway("payments_lk");

      // ------------------------------------------------------------------
      // Pay with saved card (no redirect)
      // ------------------------------------------------------------------
      if (req.body?.useSavedCard === true) {
        if (!userProfile.email) {
          return res.status(409).json({
            status: false,
            code: "NO_SAVED_CARD",
            message: "No saved card found. Please pay with another card.",
          });
        }

        const card = await strategy.findActiveCard(userProfile.email);
        if (!card) {
          return res.status(409).json({
            status: false,
            code: "NO_SAVED_CARD",
            message: "No saved card found. Please pay with another card.",
          });
        }

        if (card.expiry?.month && card.expiry?.year) {
          const year = card.expiry.year < 100 ? 2000 + card.expiry.year : card.expiry.year;
          const now = new Date();
          if (
            year < now.getFullYear() ||
            (year === now.getFullYear() && card.expiry.month < now.getMonth() + 1)
          ) {
            return res.status(409).json({
              status: false,
              code: "CARD_EXPIRED",
              message: "Your saved card has expired. Please pay with another card.",
            });
          }
        }

        const reference = `CNF_${processOrderId}_${Number(creditApplied).toFixed(2)}_1`;
        let payment;
        try {
          payment = await strategy.chargeSavedCard({
            cardId: card.id,
            amount: amountDue,
            description: `Polygon Order Confirmation #${data.invoiceNumber}`,
            reference,
          });
        } catch (chargeErr) {
          console.error("[Order Confirmation] Saved-card charge failed:", {
            processOrderId,
            reason: chargeErr?.reason,
          });
          const permanent = chargeErr?.reason === "card_not_reusable";
          return res.status(permanent ? 409 : 502).json({
            status: false,
            code: permanent ? "CARD_NOT_USABLE" : "CHARGE_FAILED",
            message: permanent
              ? "Your saved card can no longer be used. Please pay with another card."
              : "Could not verify the saved-card charge. Please check the order status before retrying.",
          });
        }

        if (!payment?.id) {
          return res.status(502).json({
            status: false,
            message: "Could not verify the saved-card payment",
          });
        }

        // Wait for the charge to settle (up to 20s)
        const paymentId = payment.id;
        const waitUntil = Date.now() + 20000;
        while (
          !["succeeded", "failed", "canceled"].includes(payment?.status) &&
          Date.now() < waitUntil
        ) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          payment = await strategy.retrievePayment(paymentId); // must exist in the strategy
        }

        if (payment?.status === "failed" || payment?.status === "canceled") {
          return res.status(402).json({
            status: false,
            code: "PAYMENT_DECLINED",
            message: "Saved-card payment was declined. Please pay with another card.",
          });
        }

        // Still processing: not an error. The webhook confirms the order when it settles.
        if (payment?.status !== "succeeded") {
          return res.status(202).json({
            status: true,
            data: { confirmed: false, processing: true, reference },
          });
        }

        if (!payment.id || typeof payment.amountCents !== "number") {
          return res.status(502).json({
            status: false,
            message: "Payment verification did not include required details",
          });
        }

        await RetailOrderDao.handleConfirmationPaymentSuccess({
          reference,
          transactionId: payment.id,
          amountPaid: payment.amountCents / 100,
        });
        return res.status(200).json({
          status: true,
          data: { confirmed: true },
        });
      }

      // ------------------------------------------------------------------
      // Pay with another card (hosted checkout)
      // ------------------------------------------------------------------
      const reference = `CNF_${processOrderId}_${creditApplied}_${Date.now()}`;
      const clientOrigin =
        req.get("origin") ||
        (req.get("referer") ? new URL(req.get("referer")).origin : null) ||
        process.env.FRONTEND_URL ||
        "https://dev.polygon.lk";

      const returnBase = `${clientOrigin}/order-confirmation/return`;
      const query = `reference=${encodeURIComponent(reference)}&processedOrderId=${encodeURIComponent(processOrderId)}`;
      const successUrl = `${returnBase}?${query}&status=success`;
      const cancelUrl = `${returnBase}?${query}&status=cancel`;

      const session = await strategy.initiatePayment({
        amount: amountDue,
        reference,
        description: `Polygon Order Confirmation #${data.invoiceNumber}`,
        customer,
        origin: clientOrigin,
        returnUrl: successUrl,
        successUrl,
        cancelUrl,
        saveCard: Boolean(userProfile.email),
      });
      console.log("[Order Confirmation] Payment session created:", {
        processOrderId,
        reference,
        sessionId: session.sessionId,
        checkoutUrl: session.checkoutUrl,
      });
      return res.json({ status: true, data: { paymentUrl: session.checkoutUrl } });
    }

    // ---- COD / COP / CASH_CREDIT / FULLY_CREDIT
    await RetailOrderDao.confirmWithoutGatewayDao({ processOrderId, userId, summary: data.summary });
    return res.json({ status: true, data: { confirmed: true } });
  } catch (err) {
    if (err.code === "NOT_FOUND") {
      return res.status(404).json({ status: false, message: "Order not found" });
    }
    if (err.code === "ALREADY_CONFIRMED") {
      return res.status(409).json({ status: false, message: "Order already confirmed" });
    }
    if (err.code === "INSUFFICIENT_CREDIT") {
      return res.status(409).json({ status: false, message: "Credit balance changed. Please review your order again." });
    }
    if (err.code === "NOT_CONFIRMABLE") {
      return res.status(409).json({ status: false, message: "This order can no longer be confirmed" });
    }
    if (err.code === "AMOUNT_MISMATCH") {
      return res.status(409).json({
        status: false,
        message: "Payment amount could not be verified. Please contact support.",
      });
    }
    console.error("confirmOrderConfirmation:", err?.code, err?.message, err);
    return res.status(500).json({ status: false, message: "Failed to confirm order" });
  }
};

exports.cancelOrderConfirmation = async (req, res) => {
  try {
    const userId = req.user.userId;
    const processOrderId = req.params.processedOrderId;

    const result = await RetailOrderDao.cancelOrderConfirmationDao({
      processOrderId,
      userId
    });

    return res.json({ status: true, data: result });
  } catch (err) {
    if (err.code === "NOT_FOUND") {
      return res.status(404).json({ status: false, message: "Order not found" });
    }
    if (err.code === "ALREADY_CANCELLED") {
      return res.status(409).json({ status: false, message: "Order is already cancelled" });
    }
    if (err.code === "ALREADY_CONFIRMED") {
      return res.status(409).json({ status: false, message: "Order is already confirmed and cannot be cancelled here" });
    }
    if (err.code === "NOT_CANCELLABLE") {
      return res.status(409).json({ status: false, message: "This order can no longer be cancelled" });
    }
    console.error("cancelOrderConfirmation:", err);
    return res.status(500).json({ status: false, message: "Failed to cancel order" });
  }
};

exports.getPausableDates = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { subscriptionId } = req.params;

    if (!subscriptionId || isNaN(Number(subscriptionId))) {
      return res.status(400).json({
        status: false,
        message: 'A valid subscriptionId is required',
      });
    }

    console.log('pausable-dates', { userId, subscriptionId }); // temporary

    const result = await RetailOrderDao.getPausableDatesDao(userId, subscriptionId);

    return res.status(200).json({
      status: true,
      message: 'Pausable dates fetched successfully',
      data: result, // { subscriptionId, orderId, validUntil, pausableDates, nextOrderDate }
    });
  } catch (error) {
    console.error('Error fetching pausable dates:', error);

    if (error === 'Recurring order not found') {
      return res.status(404).json({ status: false, message: error });
    }

    return res.status(500).json({
      status: false,
      message: 'Failed to fetch pausable dates',
    });
  }
};

exports.pauseOrderDates = async (req, res) => {
  try {
    const { userId } = req.user;
    const { orderId, pauseDates } = req.body;

    if (!orderId || Number.isNaN(Number(orderId))) {
      return res.status(400).json({ status: false, message: "A valid orderId is required" });
    }

    if (!Array.isArray(pauseDates) || pauseDates.length === 0) {
      return res.status(400).json({ status: false, message: "pauseDates must be a non-empty array" });
    }

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (pauseDates.some((d) => typeof d !== "string" || !dateRegex.test(d))) {
      return res.status(400).json({ status: false, message: "Invalid date format. Use YYYY-MM-DD" });
    }

    const result = await RetailOrderDao.pauseSubscriptionDao({
      orderId: Number(orderId),
      userId,
      pauseDates,
    });

    return res.status(201).json({
      status: true,
      message: "Subscription paused successfully",
      savedCount: result.savedCount,
      grpStatus: "Paused",
    });
  } catch (error) {
    const httpStatus = { NOT_FOUND: 404, NOT_PAUSABLE: 409, INVALID_DATES: 400 }[error.code];
    if (httpStatus) {
      return res.status(httpStatus).json({ status: false, message: error.message });
    }

    console.error("Error pausing subscription:", error);
    return res.status(500).json({ status: false, message: "Failed to save pause dates" });
  }
};

exports.cancelSubscription = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log("Endpoint hit:", fullUrl);

  try {
    const { userId } = req.user;
    const { orderId } = req.body;
    const cancelFee = 2000.00;

    console.log("Received cancel request:", { userId, orderId, cancelFee });

    if (!orderId) {
      return res.status(400).json({
        status: false,
        message: "orderId is required.",
      });
    }

    const result = await RetailOrderDao.cancelSubscriptionByOrderId({
      orderId,
      cancelFee,
    });

    console.log("Cancel result:", result);

    res.status(200).json({
      status: true,
      message: "Subscription cancelled successfully.",
      data: result,
    });
  } catch (err) {
    console.error("Error cancelling subscription:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while cancelling the subscription.",
    });
  }
};