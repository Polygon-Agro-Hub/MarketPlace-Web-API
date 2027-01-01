const { collectionofficer } = require('../startup/database');
const axios = require('axios');

const SHOUTOUT_API_URL = 'https://api.getshoutout.com/coreservice/messages';


const sendOrderConfirmationSMS = async () => {
    try {
        const orders = await getTodayOrderConfirmationDetails();
        if (!orders || orders.length === 0) {
            console.log('ℹ️ No orders found for today\'s order confirmation SMS');
            return { success: true, message: 'No orders to notify' };
        }

        const result = await sendBulkSMSNotification(orders);

        return result;
    } catch (error) {
        console.error('❌ Error in sendOrderConfirmationSMS:', error.message);
        console.error('Stack trace:', error.stack);
    }
}

const getTodayOrderConfirmationDetails = async () => {
    try {
        const [orders] = await collectionofficer.promise().query(
            `
            SELECT DISTINCT
                m.id,
                CONCAT(m.phoneCode,m.phoneNumber) AS phoneNumber,
                m.firstName AS name,
                CASE
                    WHEN DATE(p.sheduleDate) IS NOT NULL THEN DATE(p.sheduleDate)
                    WHEN m.buyerType = 'Retail' AND o.isPackage = 1 THEN CURDATE() + INTERVAL 3 DAY
                    WHEN m.buyerType = 'Wholesale' OR (m.buyerType = 'Retail' AND o.isPackage = 0) THEN CURDATE() + INTERVAL 2 DAY
                END AS ordSheduleDate
            FROM orders o
            LEFT JOIN ordersubcriptions os ON o.id = os.orderId
            LEFT JOIN marketplaceusers m ON o.userId = m.id
            LEFT JOIN processorders p ON p.orderId = o.id
            WHERE 
                (
                    -- Condition set 1 (from first query)
                    os.grpStatus = 'Active'
                    AND (
                        -- Retail + package: notify when CURDATE()+3 is a scheduled date
                        (
                            m.buyerType = 'Retail'
                            AND o.isPackage = 1
                            AND os.allSheduleDates LIKE CONCAT('%"', DATE_FORMAT(CURDATE() + INTERVAL 3 DAY, '%Y-%m-%d'), '"%')
                        )
                        OR
                        -- Wholesale, or Retail non-package: notify when CURDATE()+2 is a scheduled date
                        (
                            (m.buyerType = 'Wholesale' OR (m.buyerType = 'Retail' AND o.isPackage = 0))
                            AND os.allSheduleDates LIKE CONCAT('%"', DATE_FORMAT(CURDATE() + INTERVAL 2 DAY, '%Y-%m-%d'), '"%')
                        )
                    )
                )
                OR
                (
                    -- Condition set 2 (from second query)
                    p.status = 'Ordered'
                    AND (
                        (m.buyerType = 'Retail' AND o.isPackage = 1 AND DATE(p.sheduleDate) BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 3 DAY))
                        OR
                        ((m.buyerType = 'Wholesale' OR (m.buyerType = 'Retail' AND o.isPackage = 0)) AND DATE(p.sheduleDate) BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 2 DAY))
                    )
                    AND (
                        (EXISTS (SELECT 1 FROM orderpackage op WHERE op.orderId = p.id) AND o.isFinalizeImdt = 1)
                        OR
                        (EXISTS (SELECT 1 FROM orderadditionalitems oai WHERE oai.proOrderId = p.id) AND p.isConfirmed = 0)
                    )
                );
        `);
        return orders;
    } catch (error) {
        console.error('❌ Error fetching ready to pickup phone:', error.message);
        console.error('Stack trace:', error.stack);
        throw error;
    }
}

function formatPhoneNumber(phoneNumber) {
    if (!phoneNumber) {
        return null;
    }

    // Convert to string and trim
    phoneNumber = phoneNumber.toString().trim();

    // Remove all non-digits
    let cleaned = phoneNumber.replace(/\D/g, "");

    if (cleaned.length < 9) {
        return null;
    }

    // Handle 00 prefix (international exit code, e.g. 0094...)
    if (cleaned.startsWith("00")) {
        cleaned = cleaned.substring(2);
    }

    // If number starts with 940 (e.g. 94 + 0771234567)
    if (cleaned.startsWith("940")) {
        cleaned = "94" + cleaned.substring(3);
    } else if (cleaned.startsWith("0")) {
        cleaned = "94" + cleaned.substring(1);
    } else if (cleaned.startsWith("94")) {
        // Already has country code
    } else if (cleaned.length === 9) {
        cleaned = "94" + cleaned;
    }

    // Add + prefix if not present
    if (!cleaned.startsWith("+")) {
        cleaned = "+" + cleaned;
    }

    // Final validation (E.164: + followed by 10 to 15 digits)
    if (cleaned.length < 11 || cleaned.length > 16) {
        return null;
    }

    return cleaned;
}

const sendBulkSMSNotification = async (phone) => {
    console.log(`📱 Preparing to send SMS notifications to ${phone.length} stackeholders`);

    if (!phone || phone.length === 0) {
        console.log('ℹ️ No phone to send SMS notifications for');
        return { success: true, message: 'No phone to notify' };
    }

    try {
        const results = [];
        let successCount = 0;
        let failedCount = 0;

        const apiKey = (process.env.SHOUTOUT_API_KEY);
        const senderId = ("Polygon");

        if (!apiKey) {
            console.error('❌ SHOUTOUT_API_KEY  is not configured in environment variables');
            return {
                success: false,
                error: 'SMS API key is not configured in environment variables',
                total: phone.length,
                successCount: 0,
                failedCount: phone.length
            };
        }

        const headers = {
            Authorization: `Apikey ${apiKey}`,
            "Content-Type": "application/json",
        };

        for (const items of phone) {
            try {
                // let rawPhone = (items.phoneNumber || "").toString().trim();
                // let phoneCode = (items.phoneCode || "").toString().trim();

                // let phoneNumber = rawPhone;
                // if (phoneCode && !rawPhone.startsWith("+") && !rawPhone.startsWith("94")) {
                //     phoneNumber = phoneCode + rawPhone;
                // }

                const formattedNumber = formatPhoneNumber(items.phoneNumber);

                if (!formattedNumber) {
                    throw new Error(`Invalid phone number: ${phoneNumber}`);
                }

                let formattedDate = new Date(items.ordSheduleDate).toLocaleDateString('en-GB', {
                    weekday: 'short',
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric'
                });

                let message = `Dear Customer,\n\nyour order is scheduled for ${formattedDate}. Please review your order on the Home page at polygon.lk or under Home/Notifications in the Polygon mobile app. Tap Confirm to proceed or Cancel if not required, before 6:00 PM today.\n\nThank you.`;



                // const message = `Dear ${items.name},\n\nThis is a notification that the daily collection target has not been assigned yet. Please check the system for more details.\n\nThank you,\nPolygon Team`;
                const requestData = {
                    source: senderId,
                    destinations: [formattedNumber],
                    content: { sms: message },
                    transports: ["sms"],
                };

                console.log(`📤 Sending SMS to ${formattedNumber} for phone #${items.name}`);

                const response = await axios.post(
                    SHOUTOUT_API_URL,
                    requestData,
                    { headers, timeout: 10000 }
                );

                console.log('📨 Response:', JSON.stringify(response.data, null, 2));

                if (response.status >= 200 && response.status < 300) {
                    successCount++;
                    console.log(`✅ SMS sent successfully to ${formattedNumber} for phone #${items.name}`);
                    results.push({
                        phone: items.name,
                        phoneNumber: formattedNumber,
                        success: true,
                        response: response.data
                    });
                } else {
                    failedCount++;
                    console.error(`❌ Failed to send SMS to ${formattedNumber} for phone #${items.name}. Status: ${response.status}, Data: ${JSON.stringify(response.data)}`);
                    results.push({
                        orderId: items.name,
                        phoneNumber: formattedNumber,
                        success: false,
                        error: `Unexpected status: ${response.status}`
                    });
                }

            } catch (error) {
                failedCount++;
                console.error(`❌ Error sending SMS to ${items.phoneNumber}:`, error.message);

                if (error.response) {
                    console.error('Response status:', error.response.status);
                    console.error('Response data:', JSON.stringify(error.response.data, null, 2));

                    if (error.response.status === 401) {
                        console.error('AUTHENTICATION ERROR: Check your API key');
                    } else if (error.response.status === 400) {
                        console.error('BAD REQUEST: Check your request format');
                    } else if (error.response.status === 429) {
                        console.error('RATE LIMIT EXCEEDED: Too many requests');
                    }
                }

                results.push({
                    orderId: items.name,
                    phoneNumber: items.phoneNumber,
                    success: false,
                    error: error.message,
                    responseData: error.response?.data
                });
            }
        }

        console.log(`📱 SMS notifications summary:`);
        console.log(`   ✅ Success: ${successCount}`);
        console.log(`   ❌ Failed: ${failedCount}`);

        return {
            success: true,
            total: phone.length,
            successCount,
            failedCount,
            results
        };

    } catch (error) {
        console.error('❌ Error sending bulk SMS notifications:', error.message);
        console.error('Stack trace:', error.stack);
        throw error;
    }
};

module.exports = {
    sendOrderConfirmationSMS
}