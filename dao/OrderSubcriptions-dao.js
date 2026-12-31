const { collectionofficer } = require("../startup/database");
const QRCode = require("qrcode");
const uploadFileToS3 = require("../middlewares/s3upload");

const runQuery = (queryable, sql, params = []) =>
  new Promise((resolve, reject) => {
    queryable.query(sql, params, (err, results) => (err ? reject(err) : resolve(results)));
  });

exports.getSubscriptionPackageDao = async (packageId) => {
  const rows = await runQuery(
    collectionofficer,
    `
      SELECT id, packageType, displayName, packageFee, quarterlyPrice, halfYearPrice, annualPrice,
        status, isValid
      FROM marketplacepackages
      WHERE id = ?
      LIMIT 1
    `,
    [packageId]
  );
  return rows[0] || null;
};

exports.getSubscriptionAddonsDao = async (mainPackageId) => {
  return runQuery(
    collectionofficer,
    `
      SELECT mp.id, mp.displayName, mp.image, mp.description, mp.packageFee
      FROM packageaddon pa
      INNER JOIN marketplacepackages mp ON mp.id = pa.subId
      WHERE pa.mainId = ?
        AND mp.useOfPack = ?
        AND mp.status = ?
        AND mp.isValid = 1
      GROUP BY mp.id
      ORDER BY mp.displayName
    `,
    [mainPackageId, "Add-on", "Enabled"]
  );
};

exports.getPackagesSavingsDao = async (packageIds) => {
  if (!packageIds.length) return [];
  return runQuery(
    collectionofficer,
    `
      SELECT dp.packageId,
        ROUND(SUM((COALESCE(mi.discountedPrice, 0) - COALESCE(mi.pkgBasePrice, 0)) * COALESCE(dpi.qty, 0)), 2) AS savings
      FROM definepackage dp
      INNER JOIN (
        SELECT packageId, MAX(id) AS latestId
        FROM definepackage
        WHERE packageId IN (?)
        GROUP BY packageId
      ) latest ON latest.latestId = dp.id
      INNER JOIN definepackageitems dpi ON dpi.definePackageId = dp.id
      INNER JOIN marketplaceitems mi ON mi.id = dpi.productId
      GROUP BY dp.packageId
    `,
    [packageIds]
  );
};

exports.getCompanyCenterIdByCityDao = async (city) => {
  const rows = await runQuery(
    collectionofficer,
    `
      SELECT coc.companyCenterId AS companycenterId
      FROM deliverycharge dc
      INNER JOIN centerowncity coc ON dc.id = coc.cityId
      WHERE LOWER(dc.city) = LOWER(?)
      LIMIT 1
    `,
    [String(city || "").trim()]
  );
  return rows[0]?.companycenterId ?? null;
};

const toDateJsonArray = (dates) =>
  `[ ${(dates || []).map((d) => JSON.stringify(String(d).trim().slice(0, 10))).join(", ")} ]`;

exports.markOrderAsSubscriptionWithTransaction = async (connection, orderId) => {
  const result = await runQuery(
    connection,
    "UPDATE orders SET ordType = ? WHERE id = ?",
    ["Subscription", orderId]
  );
  if (!result.affectedRows) throw new Error("Failed to set the subscription order type");
};

exports.createOrderSubscriptionWithTransaction = async (
  connection,
  { orderId, lastSheduleDate, allSheduleDates, allocatedAmount, usedallocated, packPrice, allPackPrice, ordCount, remainOrdCount }
) => {
  const result = await runQuery(
    connection,
    `
      INSERT INTO ordersubcriptions (
        orderId, lastSheduleDate, allSheduleDates, allocatedAmount, usedallocated, packPrice, allPackPrice, ordCount, remainOrdCount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      orderId,
      lastSheduleDate,
      toDateJsonArray(allSheduleDates),
      allocatedAmount,
      usedallocated,
      packPrice,
      allPackPrice,
      ordCount,
      remainOrdCount,
    ]
  );
  return result.insertId;
};

exports.getSubscriptionOrderSummaryDao = async (orderId) => {
  const rows = await runQuery(
    collectionofficer,
    "SELECT invNo AS invoiceNumber, isConfirmed FROM processorders WHERE orderId = ? ORDER BY id ASC LIMIT 1",
    [orderId]
  );
  return rows[0] || null;
};

exports.findOrderByTransactionIdWithTransaction = async (connection, transactionId) => {
  const rows = await runQuery(
    connection,
    "SELECT orderId, invNo, isConfirmed FROM processorders WHERE transactionId = ? LIMIT 1",
    [transactionId]
  );
  return rows[0] || null;
};

const generateAndUploadQRCode = async (invNo) => {
  const qrCodeBuffer = await QRCode.toBuffer(invNo, {
    errorCorrectionLevel: "H",
    type: "png",
    width: 300,
    margin: 1,
  });
  return uploadFileToS3(qrCodeBuffer, `qr-${invNo}.png`, "qrcodes/invoices");
};

exports.createSubscriptionProcessOrderWithTransaction = async (connection, data) => {
  const {
    orderId, transactionId = null, amount, creditPaid, moneyPaid, sheduleDate,
    isConfirmed, total, fullTotal, deliveryCharge = 0,
  } = data;

  await runQuery(connection, "CALL `generate_invoice_number`(@new_inv_no)");
  const [row] = await runQuery(connection, "SELECT @new_inv_no AS inv_no");
  const invNo = row?.inv_no;
  if (!invNo) throw new Error("Failed to generate invoice number.");

  const qrCodeUrl = isConfirmed ? await generateAndUploadQRCode(invNo) : null;

  try {
    const result = await runQuery(
      connection,
      `
        INSERT INTO processorders (
          orderId, invNo, transactionId, paymentMethod,
          isPaid, amount, creditPaid, moneyPaid, status, reportStatus, qrCode, sheduleDate,
          isConfirmed,
          isCoupon, couponId, couponType, couponValue, total, fullTotal, discount, deliveryCharge
        ) VALUES (?, @new_inv_no, ?, ?, 1, ?, ?, ?, ?, NULL, ?, ?, ?, 0, NULL, NULL, 0, ?, ?, 0, ?)
      `,
      [
        orderId, transactionId, "Card", amount, creditPaid, moneyPaid, "Ordered", qrCodeUrl, sheduleDate,
        isConfirmed ? 1 : 0, total, fullTotal, deliveryCharge,
      ]
    );
    return { insertId: result.insertId, invNo, qrCodeUrl, isConfirmed: isConfirmed ? 1 : 0 };
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY" && String(err.message).includes("invNo")) {
      return exports.createSubscriptionProcessOrderWithTransaction(connection, data);
    }
    throw err;
  }
};
