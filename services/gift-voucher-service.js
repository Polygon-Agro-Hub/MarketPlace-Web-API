const path = require('path');
const nodemailer = require('nodemailer');
const CartDao = require('../dao/Cart-dao'); 

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS, // Gmail app password
  },
});

const logoPath = path.join(__dirname, '..', 'assets', 'email-template-img.png');
const voucherBannerPath = path.join(__dirname, '..', 'assets', 'gift-voucher-banner.png'); // rename to your file

const money = (n) =>
  Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

// "2027-01-01" -> "1st January 2027"
const longDate = (d) => {
  const date = new Date(d);
  const day = date.getDate();
  const suffix =
    day % 10 === 1 && day !== 11 ? 'st'
      : day % 10 === 2 && day !== 12 ? 'nd'
        : day % 10 === 3 && day !== 13 ? 'rd'
          : 'th';
  const month = date.toLocaleDateString('en-GB', { month: 'long', timeZone: 'Asia/Colombo' });
  return `${day}${suffix} ${month} ${date.getFullYear()}`;
};

const discountText = (c) => {
  if (c.type === 'Percentage') return `${c.percentage}% OFF`;
  if (c.type === 'Free Delivery' || c.type === 'Free Delivary') return 'Free Delivery';
  return `Rs. ${money(c.fixDiscount)} OFF`;
};

const buildGiftVoucherEmail = ({ firstName, coupon }) => {
  const off = discountText(coupon);

  // Terms list: only shows the lines that apply to this coupon
  const terms = [
    `Discount: ${off}`,
    Number(coupon.checkLimit) === 1 ? `Minimum order value: Rs. ${money(coupon.priceLimit)}` : null,
    coupon.applicatedTo === 'Package Only' ? 'Cart must include at least one package.' : null,
    coupon.endDate ? `Valid until: <strong>${longDate(coupon.endDate)}</strong>` : null,
  ]
    .filter(Boolean)
    .map((t) => `<li style="margin:4px 0;">${t}</li>`)
    .join('');

  const shopUrl = process.env.FRONTEND_URL || 'https://polygon.lk';

  return `
<div style="background:#fafafa;padding:20px 0;font-family:Roboto,Arial,sans-serif;">
  <table align="center" width="600" cellpadding="0" cellspacing="0"
         style="background:#fff;border:1px solid #e6e6ee;border-radius:10px;overflow:hidden;">
    <tr><td align="center" style="padding:24px 0 12px;">
      <img src="cid:polygon-logo" alt="Polygon" height="40" />
    </td></tr>
    <tr><td align="center" style="padding:8px 24px 16px;font-size:15px;font-weight:bold;color:#0b1033;">
      🎉 Congratulations! You've Won a FREE Gift Coupon from Polygon!
    </td></tr>
    <tr><td>
      <img src="cid:gift-voucher-banner" alt="A Gift Just for You"
           width="600" style="display:block;width:100%;" />
    </td></tr>
    <tr><td style="padding:24px 36px;font-size:12px;color:#0b1033;line-height:1.7;">
      <p><strong>Dear ${firstName || 'Customer'},</strong></p>
      <p>We’re excited to reward you with a special gift! Enjoy <strong>${off}</strong> your next order at polygon.lk.</p>
      <p style="text-align:center;margin:18px 0 4px;"><strong>Your Exclusive Coupon Code:</strong></p>
      <p style="text-align:center;font-size:26px;font-weight:bold;margin:0 0 18px;">${coupon.code}</p>
      <p>Simply enter this code at checkout and enjoy your discount on your next purchase!</p>
      <p style="margin-bottom:0;"><strong>Coupon Terms &amp; Conditions:</strong></p>
      <ul style="margin:4px 0 8px;padding-left:20px;">${terms}</ul>
      <p>Don’t miss out! Place your next order and enjoy your special reward.</p>
      <p><strong>Happy Shopping!</strong> ❤️</p>
      <p style="text-align:center;margin:24px 0;">
        <a href="${shopUrl}" style="background:#ff6338;color:#fff;text-decoration:none;
           padding:12px 28px;border-radius:999px;font-weight:bold;font-size:12px;">Shop Now</a>
      </p>
      <p>Thank you,<br/><strong>Polygon Team</strong></p>
    </td></tr>
  </table>
  <p style="text-align:center;font-size:11px;color:#888;margin-top:20px;">
    © ${new Date().getFullYear()} Polygon Holdings Private Limited. All Rights Reserved.<br/>
    <span style="color:#bbb;">Please note that this is an automated message.</span>
  </p>
</div>`;
};

/**
 * Called after an order that used a voucher is committed.
 * 1. Gets the customer's email
 * 2. Atomically claims one random unsent Giveaway voucher (isSended = 1)
 * 3. Emails it; if the email fails, the voucher is released (isSended = 0)
 * Does nothing when no voucher is available.
 */
exports.sendGiftVoucherToUser = async (userId) => {
  const user = await CartDao.getUserEmailInfo(userId);
  if (!user?.email) return; // nobody to send to

  const coupon = await CartDao.claimRandomGiveawayVoucher();
  if (!coupon) return; // no available vouchers -> do nothing

  try {
    await transporter.sendMail({
      from: `"Polygon" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: "🎉 You've Won a FREE Gift Coupon from Polygon!",
      html: buildGiftVoucherEmail({ firstName: user.firstName, coupon }),
      attachments: [
        { filename: 'logo.png', path: logoPath, cid: 'polygon-logo' },
        { filename: 'gift-voucher-banner.png', path: voucherBannerPath, cid: 'gift-voucher-banner' },
      ],
    });
    console.log(`Gift voucher ${coupon.code} sent to user ${userId}`);
  } catch (err) {
    await CartDao.releaseGiveawayVoucher(coupon.id); // email failed -> voucher is available again
    throw err;
  }
};