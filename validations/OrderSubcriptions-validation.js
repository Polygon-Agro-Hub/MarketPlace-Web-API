const Joi = require("joi");

const DAY_CODES = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SUBSCRIPTION_DELIVERY_COUNTS = [12, 26, 52];
exports.SUBSCRIPTION_DELIVERY_COUNTS = SUBSCRIPTION_DELIVERY_COUNTS;

const addressSchema = Joi.object({
  buildingType: Joi.string().valid("apartment", "house", "Apartment", "House").required(),
  title: Joi.string().max(5).required(),
  fullName: Joi.string().pattern(/^[A-Za-z\s.]+$/).max(255).required()
    .messages({ "string.pattern.base": "Full Name must only contain letters and spaces." }),
  phoneCode1: Joi.string().max(5).default("+94"),
  phone1: Joi.string().pattern(/^\d{9}$/).required()
    .messages({ "string.pattern.base": "Please enter a valid mobile number (format: 7XXXXXXXX)" }),
  phoneCode2: Joi.string().max(5).allow("", null),
  phone2: Joi.string().pattern(/^\d{9}$/).allow("", null),

  buildingNo: Joi.string().max(50).allow("", null),
  buildingName: Joi.string().max(255).allow("", null),
  flatNumber: Joi.string().max(50).allow("", null),
  floorNumber: Joi.string().max(50).allow("", null),
  houseNo: Joi.string().max(50).allow("", null),
  street: Joi.string().max(255).required(),
  cityName: Joi.string().max(255).required(),

  saveAs: Joi.string().max(100).allow("", null),
  geoLatitude: Joi.number().min(-90).max(90).allow(null),
  geoLongitude: Joi.number().min(-180).max(180).allow(null),
})
  .custom((value, helpers) => {
    const type = String(value.buildingType).toLowerCase();
    if (type === "house" && !String(value.houseNo || "").trim()) {
      return helpers.message("houseNo is required for house delivery");
    }
    if (
      type === "apartment" &&
      (!String(value.buildingNo || "").trim() || !String(value.buildingName || "").trim())
    ) {
      return helpers.message("buildingNo and buildingName are required for apartment delivery");
    }
    return value;
  });

const baseSubscriptionSchema = {
  packageId: Joi.number().integer().positive().required(),
  preferredDay: Joi.string().valid(...DAY_CODES).required(),
  timeSlot: Joi.string()
    .valid("08:00 AM - 12:00 PM", "12:00 PM - 04:00 PM", "04:00 PM - 09:00 PM")
    .required(),
  orderDates: Joi.array()
    .items(Joi.string().pattern(DATE_RE))
    .custom((value, helpers) => {
      if (!SUBSCRIPTION_DELIVERY_COUNTS.includes(value.length)) {
        return helpers.message(
          `orderDates must contain ${SUBSCRIPTION_DELIVERY_COUNTS.join(", ")} dates`
        );
      }
      return value;
    })
    .required(),
  lastSheduleDate: Joi.string().pattern(DATE_RE).required(),
  address: addressSchema.required(),
  pricePerDelivery: Joi.number().positive().required(),
  grandTotal: Joi.number().positive().required(),
  addonPackageIds: Joi.array().items(Joi.number().integer().positive()).unique().max(20).default([]),
  isCreditApplied: Joi.boolean().default(false),
  creditPaid: Joi.number().min(0).default(0),
  moneyPaid: Joi.number().min(0).default(0),
};

exports.createSubscriptionOrderSchema = Joi.object(baseSubscriptionSchema);
exports.initiateSubscriptionPaymentSchema = Joi.object({
  ...baseSubscriptionSchema,
  useSavedCard: Joi.boolean().default(false),
});
