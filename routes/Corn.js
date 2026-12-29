const express = require('express');
const { sendOrderConfirmationSMS } = require('../end-point/Corn-ep');
const router = express.Router();

router.get(`/order-confirmation-sms`, async (req, res) => {
    try {
        const target = await sendOrderConfirmationSMS();
        console.log('Target availability count:', target);
        res.json({ target });
    }
    catch (error) {
        console.error('Error in /api/first-target-allert route:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});


module.exports = router;


