const RetailOrderDao = require("../dao/RetailOrder-dao");
const athDao = require("../dao/Auth-dao");
const ValidateSchema = require("../validations/order-validation");
const paymentGatewayFactory = require("../services/payment/payment.factory");
const PGdao = require("../dao/Paymentgateway-dao");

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
    const page   = parseInt(req.query.page  || '1',  10);
    const limit  = parseInt(req.query.limit || '10', 10);

    // Basic guards
    if (isNaN(page)  || page  < 1) return res.status(400).json({ status: false, message: 'Invalid page parameter.'  });
    if (isNaN(limit) || limit < 1) return res.status(400).json({ status: false, message: 'Invalid limit parameter.' });

    console.log(`Fetching order history — userId: ${userId}, filter: ${filter}, page: ${page}, limit: ${limit}`);

    const result = await RetailOrderDao.getRetailOrderHistoryDao(userId, filter, page, limit);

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

exports.checkCouponAvalability = async (req, res) => {
  try {
    const { userId } = req.user;
    const { coupon, deliveryMethod } = await ValidateSchema.couponValidationSchema.validateAsync(req.body);

    console.log('coupon details', req.body);

    const currentDate = new Date();
    let discount = 0;

    // Formatter for discount: 0 to 2 decimals
    const formatPrice = (price) => {
      return parseFloat(price).toLocaleString('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
      });
    };

    // Always 2 decimals, e.g. 3,000.00 (used for priceLimit)
    const formatPriceLimit = (price) => {
      return parseFloat(price).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    };

    const couponData = await RetailOrderDao.getCouponDetailsDao(coupon);
    console.log("Coupon data:", couponData);

    if (!couponData) {
      return res.status(404).json({
        status: false,
        message: "Coupon not found.",
        discount
      });
    }

    const startDate = new Date(couponData.startDate);
    const endDate = new Date(couponData.endDate);

    if (couponData.status === 'Disabled') {
      return res.status(404).json({
        status: false,
        message: "Coupon doesn't available now.",
        discount
      });
    }

    // Check both possible spellings for Free Delivery coupon
    const isFreeDeliveryCoupon = couponData.type === 'Free Delivery' || couponData.type === 'Free Delivary';

    if (isFreeDeliveryCoupon && deliveryMethod === 'pickup') {
      return res.status(400).json({
        status: false,
        message: "Delivery-free coupons cannot be applied to In-store Pickup orders.",
        discount
      });
    }

    console.log(currentDate, startDate);

    if (currentDate < startDate) {
      return res.status(400).json({
        status: false,
        message: `This coupon will be valid from ${startDate.toLocaleDateString()}`,
        discount
      });
    }

    if (currentDate > endDate) {
      return res.status(400).json({
        status: false,
        message: `This coupon has expired on ${endDate.toLocaleDateString()}`,
        discount
      });
    }

    const cartPackage = await athDao.getCartPackageInfoDao(userId);
    const items = await athDao.getCartAdditionalInfoDao(userId);

    const packagePrice = parseFloat(cartPackage.price) || 0;
    const packageCount = Number(cartPackage.count) || 0;   // count is null when the cart has no packages
    const itemsPrice = parseFloat(items.price) || 0;
    const cartTotal = packagePrice + itemsPrice;
    console.log({ packagePrice, packageCount, itemsPrice, cartTotal });

    // ---------- "Applicable To" rule ----------
    // Package Only  -> needs at least one package; discount is worked out on the package total only
    // Entire Value  -> discount is worked out on the whole order (also used when the column is NULL)
    const isPackageOnly = couponData.applicatedTo === 'Package Only';

    if (isPackageOnly && packageCount <= 0) {
      return res.status(400).json({
        status: false,
        message: "Valid only for orders containing at least one package.",
        discount
      });
    }

    const applicableAmount = isPackageOnly ? packagePrice : cartTotal;
    // ------------------------------------------

    // ---------- Promo / Voucher usage rules ----------
    const usage = await RetailOrderDao.getCouponUsageDao(couponData.id, userId);

    if (couponData.category === 'Promos') {
      // Rule 1: same user (email) cannot use the same promo more than once
      if (usage.userUsed > 0) {
        return res.status(400).json({
          status: false,
          message: "You have already used this promo coupon.",
          discount
        });
      }
    } else if (couponData.category === 'Vouchers') {
      // Rule 4: maximum redemption limit (coupon table's own counters)
      if ((Number(couponData.usedCount) || 0) >= (Number(couponData.allowCount) || 0)) {
        return res.status(400).json({
          status: false,
          message: "The coupon has already reached its maximum number of uses.",
          discount
        });
      }
      // Rule 4: each user can redeem a voucher only once
      if (usage.userUsed > 0) {
        return res.status(400).json({
          status: false,
          message: "You have already redeemed this voucher.",
          discount
        });
      }
    }
    // -------------------------------------------------


    const minPurchaseError = () =>
      res.status(400).json({
        status: false,
        message: `This coupon is valid for minimum purchase of Rs. ${formatPriceLimit(couponData.priceLimit)}`,
        discount
      });

    const isPercentage = couponData.type === 'Percentage';
    const isFixedAmount = couponData.type === 'Fixed Amount';

    if (!isPercentage && !isFixedAmount && !isFreeDeliveryCoupon) {
      return res.status(400).json({
        status: false,
        message: "Invalid coupon type.",
        discount
      });
    }

    // Minimum purchase check, measured on the WHOLE cart (packages + products),
    // even for Package Only coupons. Only the discount itself is limited to the package amount.
    if (couponData.checkLimit === 1 && cartTotal < Number(couponData.priceLimit)) {
      return minPurchaseError();
    }

    if (isPercentage) {
      discount = applicableAmount * couponData.percentage / 100;
    } else if (isFixedAmount) {
      // e.g. 6,000 of packages with a 500 OFF voucher -> discount 500 -> 5,500
      discount = Math.min(Number(couponData.fixDiscount) || 0, applicableAmount);
    } else {
      discount = 0; // Free Delivery: delivery charge is removed on the frontend
    }

    res.status(200).json({
      status: true,
      message: "Coupon is valid.",
      discount: formatPrice(discount),
      type: couponData.type
    });
  } catch (err) {
    console.error("Error checking coupon availability:", err);
    res.status(500).json({
      status: false,
      message: "Invalid coupon code",
    });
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

exports.getOrderConfirmation = async (req, res) => {
  try {
    const userId = req.user.userId;
    const processOrderId = req.params.processedOrderId;
    const buyerType = req.user.buyerType

    console.log("Fetching order confirmation for processOrderId:", processOrderId, "for userId:", userId);

    const data = await  RetailOrderDao.getOrderConfirmationDao(processOrderId, userId, buyerType);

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
        firstName: data.details.receiver.name || userProfile.firstName || "Customer",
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
