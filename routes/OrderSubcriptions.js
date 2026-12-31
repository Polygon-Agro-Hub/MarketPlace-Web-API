const express = require("express");
const OrderSubcriptionsEp = require("../end-point/OrderSubcriptions-ep");
const authMiddleware = require("../middlewares/authMiddleware");

const router = express.Router();

router.get("/schedule-info", authMiddleware, OrderSubcriptionsEp.getSubscriptionScheduleInfo);
router.get("/addons/:packageId", authMiddleware, OrderSubcriptionsEp.getSubscriptionAddons);
router.get("/package-content/:packageId", authMiddleware, OrderSubcriptionsEp.getSubscriptionPackageContent);
router.post("/create-order", authMiddleware, OrderSubcriptionsEp.createSubscriptionOrder);
router.post("/initiate-payment", authMiddleware, OrderSubcriptionsEp.initiateSubscriptionPayment);
router.get("/order-status/:reference", authMiddleware, OrderSubcriptionsEp.getSubscriptionOrderStatus);

module.exports = router;
