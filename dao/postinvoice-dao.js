const { collectionofficer } = require("../startup/database");

exports.getInvoiceDetailsDAO = (processOrderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT
        o.id AS orderId,
        o.centerId,
        o.orderApp,
         o.ordType AS ordType,
        o.delivaryMethod AS deliveryMethod,
        po.discount AS orderDiscount,
        o.createdAt AS invoiceDate,
        po.sheduleDate AS scheduledDate,
        o.buildingType,
        o.title,
        o.fullName,
        o.phonecode1,
        o.phone1,
        po.isCoupon,
        po.couponType,
        po.couponValue,
        po.invNo AS invoiceNumber,
        po.paymentMethod AS paymentMethod,
        po.fullTotal AS grandTotal,
        mu.email AS userEmail,
        po.isPaid,
        po.creditPaid,
        po.moneyPaid,
        po.status AS orderStatus,
        CASE
          WHEN o.buildingType = 'House' THEN oh.houseNo
          WHEN o.buildingType = 'Apartment' THEN oa.houseNo
          ELSE NULL
        END AS houseNo,
        CASE
          WHEN o.buildingType = 'House' THEN oh.streetName
          WHEN o.buildingType = 'Apartment' THEN oa.streetName
          ELSE NULL
        END AS streetName,
        CASE
          WHEN o.buildingType = 'House' THEN oh.city
          WHEN o.buildingType = 'Apartment' THEN oa.city
          ELSE NULL
        END AS city,
        oa.buildingNo,
        oa.buildingName,
        oa.unitNo,
        oa.floorNo,
        po.deliveryCharge AS deliveryFee,
        po.curDlvrCharge AS curDlvrCharge
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      LEFT JOIN orderhouse oh ON o.id = oh.orderId AND o.buildingType = 'House'
      LEFT JOIN orderapartment oa ON o.id = oa.orderId AND o.buildingType = 'Apartment'
      LEFT JOIN marketplaceusers mu ON o.userId = mu.id
      WHERE po.id = ?
    `;

    collectionofficer.query(sql, [processOrderId], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results[0] || null);
    });
  });
};

exports.getFamilyPackItemsDAO = (orderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        op.id,
        op.qty,
        mp.id AS packageId,
        mp.displayName AS name,
        op.reviewValue,
        -- Add-on: its own packageFee. Main: subscription packPrice, else packageFee
        IF(mp.useOfPack = 'Add-on', mp.packageFee, COALESCE(
                (
                    SELECT os1.packPrice
                    FROM processorders p1
                    JOIN orders o1          ON o1.id = p1.orderId
                    JOIN ordersubcriptions os1 ON os1.orderId = o1.id
                    WHERE p1.id = op.orderId
                    ORDER BY os1.id DESC
                    LIMIT 1
                ),
                mp.packageFee
            )) * op.qty AS amount
      FROM orderpackage op
      JOIN marketplacepackages mp ON op.packageId = mp.id
      WHERE op.orderId = ?
      ORDER BY (mp.useOfPack = 'Add-on'), op.id
    `;

    collectionofficer.query(sql, [orderId], (err, results) => {
      if (err) return reject(err);

      const expanded = [];
      results.forEach((row) => {
        const qty = Number(row.qty) || 1;
        const perPackage = (parseFloat(row.amount) || 0) / qty;
        for (let i = 0; i < row.qty; i++) {
          expanded.push({ ...row, amount: perPackage.toFixed(2) });
        }
      });

      resolve(expanded);
    });
  });
};

exports.getAdditionalItemsDAO = (id) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT
        oai.id,
        mi.displayName AS name,
        oai.unit, 
        mi.normalprice AS unitPrice,
        oai.qty AS quantity,
        oai.normalPrice,
        oai.price AS amount,
        oai.discount AS itemDiscount,
        cv.image AS image
      FROM orderadditionalitems oai
      JOIN marketplaceitems mi ON oai.productId = mi.id
      JOIN plant_care.cropvariety cv ON mi.varietyId = cv.id
      WHERE oai.proOrderId = ?
    `;

    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results);
    });
  });
};

exports.getBillingDetailsDAO = (orderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        o.title,
        o.fullName,
        o.phoneCode1,
        o.phone1,
        o.buildingType,
        po.couponValue,
        po.curDlvrCharge AS deliveryFee,
        COALESCE(oh.houseNo, oa.houseNo) AS houseNo,
        COALESCE(oh.streetName, oa.streetName) AS street,
        COALESCE(oh.city, oa.city) AS city
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      LEFT JOIN orderhouse oh ON o.id = oh.orderId
      LEFT JOIN orderapartment oa ON o.id = oa.orderId
      WHERE o.id = ?
      LIMIT 1
    `;

    collectionofficer.query(sql, [orderId], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results[0] || null);
    });
  });
};

exports.getPickupCenterDetailsDAO = (centerId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT * FROM collection_officer.distributedcenter WHERE id = ?
    `;

    collectionofficer.query(sql, [centerId], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results[0] || null);
    });
  });
};

// Replaces getDeliveryChargeByCityDAO.
// The charge is read from the order itself (processorders.curDlvrCharge),
// not from the deliverycharge table, so later city rate changes don't affect it.
exports.getOrderDeliveryChargeDAO = (processOrderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT
        id,
        curDlvrCharge AS charge
      FROM processorders
      WHERE id = ?
      LIMIT 1
    `;

    collectionofficer.query(sql, [processOrderId], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results[0] || null);
    });
  });
};

exports.getPosPackageDetailsDAO = (orderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT                                           
        mp.id AS packageId,
        mp.displayName AS packageName,               
        mp.productPrice AS packagePrice,             
        op.qty AS packageCount,                      
        JSON_ARRAYAGG(
          JSON_OBJECT(
            'typeName', pt.typeName,
            'productName', mpi.displayName,
            'unit', mpi.unitType,
            'price', opi.price,
            'qty', opi.qty,
            'displayQty', CASE
                WHEN mpi.unitType = 'g' THEN ROUND(opi.qty * 1000)
                ELSE opi.qty
              END
          )
        ) AS items                               
      FROM orderpackage op
      LEFT JOIN marketplacepackages mp ON op.packageId = mp.id
      LEFT JOIN orderpackageitems opi ON op.id = opi.orderPackageId
      LEFT JOIN producttypes pt ON opi.productType = pt.id
      LEFT JOIN marketplaceitems mpi ON opi.productId = mpi.id
      WHERE op.orderId = ?                                
      GROUP BY mp.id, mp.displayName, mp.productPrice, op.qty;
    `;

    collectionofficer.query(sql, [orderId], (err, results) => {
      if (err) {
        return reject(err);
      }
      resolve(results);
    });
  });
};