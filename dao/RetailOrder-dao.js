const {
  plantcare,
  collectionofficer,
} = require("../startup/database");
const CartDao = require("./Cart-dao");
const QRCode = require("qrcode");
const uploadFileToS3 = require("../middlewares/s3upload");

exports.getRetailCartDao = (userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
        SELECT 
            RC.packageId,
            RC.packageItemId,
            RC.productId,
            RC.unit,
            RC.qty,
            RC.isPackage,
            MP.displayName AS packageName,
            MPI.displayName AS productName,
            MPI.normalPrice AS productPrice,
            MPI.discountedPrice AS productDiscountedPrice,
            MPI.discount as productDiscount,
            PD.quantity AS packageQuantity,
            PD.quantityType AS packageQuantityType,
            PD.price AS packagePrice,
            PD.discount AS packageDiscount,
            PD.discountedPrice AS packageDiscountedPrice
        FROM retailcart RC
        LEFT JOIN marketplacepackages MP ON RC.packageId = MP.id
        LEFT JOIN packagedetails PD ON RC.packageItemId = PD.id
        LEFT JOIN marketplaceitems MPI ON RC.productId = MPI.id
        WHERE RC.userId = ?
    `;

    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) {
        reject(err);
      } else {
        console.log("getRetailCartDao raw results", results);

        // Transform the results into the desired format
        const formattedResults = [];
        const additionalItems = {
          packageName: "Additional Items",
          amountPackage: 0,
          Items: []
        };

        // First process packages
        const packageMap = new Map();

        results.forEach(item => {
          if (item.isPackage === 1) {
            if (!packageMap.has(item.packageId)) {
              // Calculate package amount based on your rules
              let packageAmount = 0;

              if (item.qty == item.packageQuantity) {
                // If quantity matches package quantity, use package price minus discount
                packageAmount = (item.packagePrice - (item.packageDiscount || 0));
              } else {
                // Otherwise calculate based on product prices
                const pricePerUnit = (item.productDiscountedPrice || item.productPrice);
                packageAmount = item.qty * pricePerUnit;
              }

              packageMap.set(item.packageId, {
                packageName: item.packageName,
                packageId: item.packageId,
                amountPackage: packageAmount,
                Items: []
              });
            }

            const packageObj = packageMap.get(item.packageId);
            packageObj.Items.push({
              packageItemId: item.packageItemId,
              productId: item.productId,
              unit: item.unit,
              qty: item.qty,
              productName: item.productName,
              productPrice: item.productPrice,
              productDiscountedPrice: item.productDiscountedPrice,
              productDiscount: item.productDiscount,
              packageQuantity: item.packageQuantity,
              packageQuantityType: item.packageQuantityType,
              packagePrice: item.packagePrice,
              packageDiscount: item.packageDiscount,
              packageDiscountedPrice: item.packageDiscountedPrice
            });
          } else {
            // Calculate amount for additional items
            const itemAmount = item.qty * (item.productDiscountedPrice || item.productPrice);

            additionalItems.Items.push({
              productId: item.productId,
              unit: item.unit,
              qty: item.qty,
              productName: item.productName,
              productPrice: item.productPrice,
              productDiscountedPrice: item.productDiscountedPrice,
              productDiscount: item.productDiscount
            });

            additionalItems.amountPackage += itemAmount;
          }
        });

        // Add packages to formatted results
        packageMap.forEach(pkg => {
          formattedResults.push(pkg);
        });

        // Add additional items if any
        if (additionalItems.Items.length > 0) {
          formattedResults.push(additionalItems);
        }

        console.log("Formatted cart data:", JSON.stringify(formattedResults, null, 2));
        resolve(formattedResults);
      }
    });
  });
};

const getRetailOrderHistoryDao = async (userId, filter, scheduleType = 'one-time', page = 1, limit = 10) => {
  return new Promise((resolve, reject) => {
    if (!userId) {
      return reject('Invalid userId');
    }

    let whereClause = ` WHERE o.userId = ?`;
    const scheduleTypeClause = scheduleType === 'recurring'
      ? ` AND LOWER(TRIM(COALESCE(o.sheduleType, ''))) <> 'one time'
          AND TRIM(COALESCE(o.sheduleType, '')) <> ''
          AND EXISTS (
            SELECT 1
            FROM ordersubcriptions recurringSubscription
            WHERE recurringSubscription.orderId = o.id
          )`
      : ` AND LOWER(TRIM(COALESCE(o.sheduleType, ''))) = 'one time'`;
    whereClause += scheduleTypeClause;

    if (filter === 'this-week') {
      whereClause += ` AND o.createdAt >= DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY) 
                      AND o.createdAt < DATE_ADD(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 7 DAY)`;
    } else if (filter === 'last-week') {
      whereClause += ` AND o.createdAt >= DATE_SUB(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 7 DAY)
                      AND o.createdAt < DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)`;
    } else if (filter === 'last-2-weeks') {
      whereClause += ` AND o.createdAt >= DATE_SUB(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 14 DAY)
                      AND o.createdAt < DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)`;
    } else if (filter === 'this-month') {
      whereClause += ` AND o.createdAt >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
                      AND o.createdAt < DATE_ADD(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 1 MONTH)`;
    } else if (filter === 'last-3-months') {
      whereClause += ` AND o.createdAt >= DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 3 MONTH)
                      AND o.createdAt < DATE_FORMAT(CURDATE(), '%Y-%m-01')`;
    }

    const countQuery = `
      SELECT COUNT(*) AS total
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      ${whereClause}
    `;

    const offset = (page - 1) * limit;

    const orderQuery = `
      SELECT 
        po.id AS orderId,
        po.sheduleDate AS scheduleDate,
        po.createdAt AS createdAt,
        o.sheduleTime AS scheduleTime,
        o.selectedDays AS selectedDays,
        o.delivaryMethod AS delivaryMethod,
        o.ordType AS ordType,
        o.validityPeriod AS validityPeriod,
        (
          SELECT os.packPrice
          FROM ordersubcriptions os
          WHERE os.orderId = o.id
          ORDER BY os.id DESC
          LIMIT 1
        ) AS packFee,
        (
          -- main + all add-ons for one delivery (shown next to the plan length)
          SELECT os.allPackPrice
          FROM ordersubcriptions os
          WHERE os.orderId = o.id
          ORDER BY os.id DESC
          LIMIT 1
        ) AS allPackPrice,
        po.discount AS orderDiscount,
        po.fulltotal AS fullTotal,
        po.amount AS paidAmount,
        po.deliveryCharge AS deliveryCharge,
        po.curDlvrCharge AS curDlvrCharge,
        po.isCoupon AS isCoupon,
        po.couponType AS couponType,
        po.invNo AS invoiceNo,
        po.isFinalized AS isFinalized,
        po.status AS processStatus,
        po.deliveredTime AS deliveredTime,
        o.sheduleType AS scheduleType,
        (
          SELECT os.grpStatus
          FROM ordersubcriptions os
          WHERE os.orderId = o.id
          ORDER BY os.id DESC
          LIMIT 1
        ) AS recurringStatus,
        (
          SELECT GROUP_CONCAT(DISTINCT mp.displayName ORDER BY mp.displayName SEPARATOR ', ')
          FROM orderpackage op
          INNER JOIN marketplacepackages mp ON mp.id = op.packageId
          WHERE op.orderId = po.id AND mp.useOfPack = 'Main'
        ) AS recurringPackageNames,
        (
          SELECT JSON_OBJECT(
            'addonCount', COUNT(DISTINCT mp.displayName),
            'addonFeeSum', SUM(mp.packageFee)
          )
          FROM orderpackage op
          INNER JOIN marketplacepackages mp ON mp.id = op.packageId
          WHERE op.orderId = po.id AND mp.useOfPack <> 'Main'
        ) AS addon,
        (SELECT mc.id FROM marcketplacecomplain mc
          WHERE mc.userId = o.userId
            AND mc.complain LIKE CONCAT('Complaint regarding Invoice No : ', po.invNo, '<br/>%')
          ORDER BY mc.createdAt DESC, mc.id DESC LIMIT 1) AS complaintId,
        (SELECT mc.status FROM marcketplacecomplain mc
          WHERE mc.userId = o.userId
            AND mc.complain LIKE CONCAT('Complaint regarding Invoice No : ', po.invNo, '<br/>%')
          ORDER BY mc.createdAt DESC, mc.id DESC LIMIT 1) AS complaintStatus
      FROM orders o
      LEFT JOIN processorders po ON o.id = po.orderId
      ${whereClause}
      ORDER BY po.createdAt DESC
      LIMIT ? OFFSET ?
    `;

    const familyPackItemsQuery = `
      SELECT 
        op.id,
        mp.productPrice AS amount
      FROM orderpackage op
      JOIN marketplacepackages mp ON op.packageId = mp.id
      WHERE op.orderId = ?
    `;

    const additionalItemsQuery = `
        SELECT
          oai.id,
          mi.displayName AS name,
          oai.unit,
          ROUND(
            oai.normalPrice / NULLIF(
              CASE WHEN LOWER(oai.unit) = 'g' THEN oai.qty / 1000 ELSE oai.qty END,
              0
            ),
            2
          ) AS unitPrice,
          oai.qty AS quantity,
          oai.normalPrice AS amount,
          oai.discount AS itemDiscount,
          oai.normalPrice AS finalPrice,
          pc.image AS image
        FROM orderadditionalitems oai
        JOIN marketplaceitems mi ON oai.productId = mi.id
        LEFT JOIN (
          SELECT cropGroupId, MIN(image) AS image
          FROM plant_care.cropvariety
          GROUP BY cropGroupId
        ) pc ON mi.varietyId = pc.cropGroupId
        WHERE oai.proOrderId = ?
      `;

    // Step 1: Get total count
    collectionofficer.query(countQuery, [userId], (countErr, countResult) => {
      if (countErr) {
        return reject('Count query error: ' + countErr);
      }

      const total = countResult[0]?.total || 0;

      // Step 2: Get paginated orders
      collectionofficer.query(orderQuery, [userId, limit, offset], async (err, orders) => {
        if (err) {
          return reject('Error fetching retail order history: ' + err);
        }

        try {
          const normalizedOrders = await Promise.all(
            orders.map(async (order) => {
              const familyPackItems = await new Promise((res, rej) => {
                collectionofficer.query(familyPackItemsQuery, [order.orderId], (err, items) => {
                  if (err) return rej('Family pack query error: ' + err);
                  res(items || []);
                });
              });

              const additionalItems = await new Promise((res, rej) => {
                collectionofficer.query(additionalItemsQuery, [order.orderId], (err, items) => {
                  if (err) return rej('Additional items query error: ' + err);
                  res(items || []);
                });
              });

              const fullTotal = parseFloat(order.fullTotal || 0).toFixed(2);
              const scheduleType = String(order.scheduleType || 'Recurring');
              const scheduleTitle = {
                'Once a week': 'Once a Week',
                'Twice a week': 'Twice a Week',
              }[scheduleType] || scheduleType;
              const recurringTitle = order.recurringPackageNames
                ? `${order.recurringPackageNames} Recurring Order`
                : `${scheduleTitle} Recurring Order`;

              // canComplain: status Delivered/Picked up AND within 24 hours after deliveredTime
              const deliveredAt = order.deliveredTime ? new Date(order.deliveredTime) : null;
              const diffMs = deliveredAt ? Date.now() - deliveredAt.getTime() : null;
              const isEligibleStatus = ['delivered', 'picked up'].includes(
                String(order.processStatus || '').toLowerCase()
              );
              const canComplain =
                isEligibleStatus &&
                  diffMs !== null &&
                  diffMs >= 0 &&
                  diffMs <= 24 * 60 * 60 * 1000
                  ? 1
                  : 0;

              return {
                orderId: String(order.orderId) || 'N/A',
                invoiceNo: order.invoiceNo ? String(order.invoiceNo) : 'N/A',
                scheduleDate: order.scheduleDate || 'N/A',
                scheduleTime: order.scheduleTime || 'N/A',
                delivaryMethod: order.delivaryMethod || 'N/A',
                scheduleType,
                ordType: order.ordType || null,
                validityPeriod: order.validityPeriod != null ? Number(order.validityPeriod) : null,
                packFee: order.packFee != null ? Number(order.packFee) : null,
                allPackPrice: order.allPackPrice != null ? Number(order.allPackPrice) : null,
                recurringTitle,
                recurringPackageNames: order.recurringPackageNames || null,
                addon : order.addon || { addonCount: 0, addonFeeSum: 0 },
                selectedDays: order.selectedDays || null,
                fullTotal: `Rs. ${fullTotal}`,
                paidAmount: order.paidAmount != null ? parseFloat(order.paidAmount) : null,
                deliveryCharge: order.deliveryCharge != null ? parseFloat(order.deliveryCharge) : null,
                curDlvrCharge: order.curDlvrCharge != null ? parseFloat(order.curDlvrCharge) : null,
                isFreeDeliveryCoupon:
                  !!order.isCoupon &&
                  ['free delivery', 'free delivary'].includes(
                    String(order.couponType || '').trim().toLowerCase()
                  ),
                createdAt: order.createdAt || 'N/A',
                grpStatus: order.recurringStatus || null,
                recurringStatus: order.recurringStatus || null,
                processStatus: order.processStatus || 'Pending',
                isFinalized: order.isFinalized === 1,
                deliveredTime: order.deliveredTime || null,
                canComplain,
                complaintId: order.complaintId || null,
                complaintStatus: order.complaintStatus || null,
              };
            })
          );

          resolve({
            orders: normalizedOrders,
            pagination: {
              total,
              page,
              limit,
              totalPages: Math.ceil(total / limit),
              hasMore: page * limit < total,
            },
          });
        } catch (processingErr) {
          reject('Error processing order totals: ' + processingErr);
        }
      });
    });
  });
};

const getRecurringOrderDetailsDao = (userId, processOrderId) =>
  new Promise((resolve, reject) => {
    const headerQuery = `
      SELECT
        o.id AS sourceOrderId,
        os.orderId,
        os.id AS subscriptionId,
        o.ordType AS ordType,
        o.sheduleType AS scheduleType,
        o.selectedDays AS selectedDays,
        o.sheduleTime AS scheduleTime,
        o.delivaryMethod AS deliveryType,
        o.validityPeriod AS validityPeriod,
        os.grpStatus AS groupStatus,
        os.lastSheduleDate AS ordersUntil,
        (
  SELECT GROUP_CONCAT(DISTINCT mp.displayName ORDER BY mp.displayName SEPARATOR ', ')
  FROM processorders ppo
  INNER JOIN orderpackage op ON op.orderId = ppo.id
  INNER JOIN marketplacepackages mp ON mp.id = op.packageId
  WHERE ppo.orderId = o.id and mp.useOfPack = 'Main'
) AS packageNames
      FROM processorders po
      INNER JOIN orders o ON o.id = po.orderId
      LEFT JOIN ordersubcriptions os ON os.orderId = o.id
      WHERE po.id = ?
        AND o.userId = ?
        AND LOWER(TRIM(COALESCE(o.sheduleType, ''))) <> 'one time'
        AND TRIM(COALESCE(o.sheduleType, '')) <> ''
        AND EXISTS (
          SELECT 1
          FROM ordersubcriptions
          WHERE ordersubcriptions.orderId = o.id
        )
      LIMIT 1
    `;

    collectionofficer.query(headerQuery, [processOrderId, userId], (headerErr, headerRows) => {
      if (headerErr) return reject(`Error fetching recurring order details: ${headerErr}`);
      if (!headerRows.length) return reject('Recurring order not found');

      const header = headerRows[0];
      const scheduleType = String(header.scheduleType || 'Recurring');
      resolve({
        sourceOrderId: header.sourceOrderId,
        header: {
          displayName: header.packageNames || null,
          subscriptionId: header.subscriptionId || null,
          orderId: header.orderId || null,
          ordType: header.ordType || null,
          scheduleType,
          selectedDays: header.selectedDays || [],
          scheduleTime: header.scheduleTime || 'N/A',
          deliveryType: header.deliveryType || 'Delivery',
          grpStatus: header.groupStatus || 'Active',
          status: header.groupStatus || 'Active',
          validityPeriod: header.validityPeriod || null,
          ordersUntil: header.ordersUntil || null,
        },
      });
    });
  });

const getRecurringScheduledPreviousOrdersDao = (userId, sourceOrderId) =>
  new Promise((resolve, reject) => {
    const previousOrdersQuery = `
      SELECT
        po.id AS orderId,
        po.sheduleDate AS scheduleDate,
        po.createdAt AS createdAt,
        o.sheduleTime AS scheduleTime,
        o.delivaryMethod AS deliveryType,
        o.sheduleType AS scheduleType,
        CASE
          WHEN LOWER(TRIM(po.status)) IN ('delivered', 'return', 'return received')
            AND po.curDlvrCharge IS NOT NULL
            AND NOT (COALESCE(po.isCoupon, 0) = 1 AND po.couponType = 'Free Delivery')
            THEN COALESCE(po.fulltotal, 0) - COALESCE(po.deliveryCharge, 0) + po.curDlvrCharge
          ELSE po.fulltotal
        END AS fullTotal,
        po.invNo AS invoiceNo,
        po.status AS processStatus,
        po.isFinalized AS isFinalized
      FROM processorders po
      INNER JOIN orders o ON o.id = po.orderId
      WHERE po.orderId = ?
        AND o.userId = ?
        AND LOWER(TRIM(COALESCE(o.sheduleType, ''))) <> 'one time'
        AND TRIM(COALESCE(o.sheduleType, '')) <> ''
        AND EXISTS (
          SELECT 1
          FROM ordersubcriptions recurringSubscription
          WHERE recurringSubscription.orderId = o.id
        )
      ORDER BY po.sheduleDate DESC, po.createdAt DESC
    `;

    collectionofficer.query(
      previousOrdersQuery,
      [sourceOrderId, userId],
      (ordersErr, orderRows) => {
        if (ordersErr) return reject(`Error fetching scheduled recurring orders: ${ordersErr}`);
        resolve(orderRows || []);
      },
    );
  });

// Recurring order (Subscription or Regular): main packages + add-ons per delivery
// (orderpackage rows of the first delivery). Add-on = packageFee x qty.
// Main: Subscription = ordersubcriptions.packPrice, Regular = packageFee x qty.
const getSubscriptionPackagesDao = (orderId) =>
  new Promise((resolve, reject) => {
    const sql = `
      SELECT op.packageId, op.qty, mp.displayName, mp.useOfPack, mp.packageFee,
             os.packPrice, o.ordType
      FROM orders o
      LEFT JOIN ordersubcriptions os ON os.orderId = o.id
      INNER JOIN orderpackage op
        ON op.orderId = (SELECT MIN(p.id) FROM processorders p WHERE p.orderId = o.id)
      INNER JOIN marketplacepackages mp ON mp.id = op.packageId
      WHERE o.id = ?
      ORDER BY (mp.useOfPack = 'Add-on'), op.id
    `;

    collectionofficer.query(sql, [orderId], (err, rows) => {
      if (err) return reject(`Error fetching subscription packages: ${err}`);
      if (!rows || !rows.length) return resolve({ packages: [], perDeliveryTotal: null });

      const isAddon = (row) => row.useOfPack === 'Add-on';

      const addons = rows.filter(isAddon).map((row) => {
        const qty = parseInt(row.qty, 10) || 1;
        return {
          packageId: row.packageId,
          name: row.displayName,
          type: 'Add-on',
          qty,
          price: round2(toNum(row.packageFee) * qty),
        };
      });
      const usePackPrice = rows[0].ordType === 'Subscription' && rows[0].packPrice !== null;
      const mains = rows.filter((row) => !isAddon(row)).map((row, i) => {
        const qty = parseInt(row.qty, 10) || 1;
        return {
          packageId: row.packageId,
          name: row.displayName,
          type: 'Main',
          qty,
          price: usePackPrice
            ? (i === 0 ? round2(toNum(row.packPrice)) : 0)
            : round2(toNum(row.packageFee) * qty),
        };
      });

      const perDeliveryTotal = round2(
        [...mains, ...addons].reduce((sum, p) => sum + p.price, 0)
      );

      resolve({ packages: [...mains, ...addons], perDeliveryTotal });
    });
  });

const getOrderComplaintDao = (userId, orderId) =>
  new Promise((resolve, reject) => {
    const sql = `
      SELECT mc.id, mc.refId, mc.complain, mc.reply, mc.status,
             mc.replyTime, mc.createdAt, cc.categoryEnglish AS category
      FROM processorders po
      JOIN orders o ON o.id = po.orderId AND o.userId = ?
      JOIN marcketplacecomplain mc
        ON mc.userId = o.userId
       AND mc.complain LIKE CONCAT('Complaint regarding Invoice No : ', po.invNo, '<br/>%')
      LEFT JOIN agro_world_admin.complaincategory cc ON cc.id = mc.complaicategoryId
      WHERE po.id = ?
      ORDER BY mc.createdAt DESC, mc.id DESC
      LIMIT 1
    `;
    collectionofficer.query(sql, [userId, orderId], (err, rows) =>
      err ? reject(err) : resolve(rows[0] || null),
    );
  });

const getComplaintImagesDao = (complainId) =>
  new Promise((resolve, reject) => {
    collectionofficer.query(
      `SELECT id, image AS url FROM marcketplacecomplainimages WHERE complainId = ? ORDER BY id`,
      [complainId],
      (err, rows) => (err ? reject(err) : resolve(rows || [])),
    );
  });


exports.insertHomeDeliveryDetails = (addressData) => {
  return new Promise((resolve, reject) => {
    const sql = `
          INSERT INTO homedeliverydetails (buildingType, houseNo, street, city, buildingName, buildingNo, flatNo, floorNo)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;
    const values = [
      addressData.buildingType,
      addressData.houseNo,
      addressData.street,
      addressData.city,
      addressData.buildingName,
      addressData.buildingNo,
      addressData.flatNo,
      addressData.floorNo
    ];
    collectionofficer.query(sql, values, (err, result) => {
      if (err) return reject(err);
      resolve(result); // result.insertId contains the new ID
    });
  });
};


// check and remove this dao - Tharaka ---------------------------------------------------------
exports.insertRetailOrder = (data) => {
  return new Promise((resolve, reject) => {
    const sql = `
          INSERT INTO retailorder (
              userId, fullName, delivaryMethod, centerId, homedeliveryId,
              title, phonecode1, phone1, phonecode2, phone2,
              isCoupon, couponValue, total, discount,
              sheduleType, sheduleDate, sheduleTime
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
    const values = [
      data.userId,
      data.fullName,
      data.deliveryMethod,
      data.centerId,
      data.homedeliveryId,
      data.title,
      data.phonecode1,
      data.phone1,
      data.phonecode2,
      data.phone2,
      data.isCoupon,
      data.couponValue,
      data.total,
      data.discount,
      data.scheduleType,
      data.scheduleDate,
      data.scheduleTime,
    ];
    collectionofficer.query(sql, values, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
};

//------------------------------------------------------------------------------------------

const getLastAddress = (userId) => {
  return new Promise((resolve, reject) => {

    const userQuery = `
        SELECT 
                id as userId,
                buildingType,
                billingTitle as title,
                billingName as fullName,
                billingPhone1 as phone1,
                billingPhone2 as phone2,
                billingPhoneCode1 as phonecode1,
                billingPhoneCode2 as phonecode2,
                longitude,
                latitude
              FROM marketplaceusers
              WHERE id = ?
            `;

    collectionofficer.query(userQuery, [userId], (err, userResults) => {
      if (err) {
        return reject(err);
      }

      if (userResults.length === 0) {
        return resolve(null); // No user found
      }

      const userData = userResults[0];

      // Fetch address details based on building type
      if (userData.buildingType === 'Apartment') {
        const apartmentQuery = `
          SELECT 
            buildingNo,
            buildingName,
            unitNo,
            floorNo,
            houseNo,
            streetName,
            city
          FROM apartment
          WHERE customerId = ?
          ORDER BY id DESC
          LIMIT 1
        `;

        collectionofficer.query(apartmentQuery, [userId], (err, apartmentResults) => {
          if (err) {
            return reject(err);
          }

          if (apartmentResults.length === 0) {
            return resolve(null); // No address found
          }

          const addressData = apartmentResults[0];

          const result = {
            buildingType: userData.buildingType,
            title: userData.title,
            fullName: userData.fullName,
            phone1: userData.phone1,
            phone2: userData.phone2,
            phonecode1: userData.phonecode1,
            phonecode2: userData.phonecode2,
            longitude: userData.longitude,
            latitude: userData.latitude,
            buildingNo: addressData.buildingNo || '',
            buildingName: addressData.buildingName || '',
            unitNo: addressData.unitNo || '',
            floorNo: addressData.floorNo || '',
            houseNo: addressData.houseNo || '',
            streetName: addressData.streetName || '',
            city: addressData.city || ''
          };

          resolve(result);
        });

      } else if (userData.buildingType === 'House') {
        const houseQuery = `
          SELECT 
            houseNo,
            streetName,
            city
          FROM house
          WHERE customerId = ?
          ORDER BY id DESC
          LIMIT 1
        `;

        collectionofficer.query(houseQuery, [userId], (err, houseResults) => {
          if (err) {
            return reject(err);
          }

          if (houseResults.length === 0) {
            return resolve(null); // No address found
          }

          const addressData = houseResults[0];

          const result = {
            buildingType: userData.buildingType,
            title: userData.title,
            fullName: userData.fullName,
            phone1: userData.phone1,
            phone2: userData.phone2,
            phonecode1: userData.phonecode1,
            phonecode2: userData.phonecode2,
            longitude: userData.longitude,
            latitude: userData.latitude,
            houseNo: addressData.houseNo || '',
            streetName: addressData.streetName || '',
            city: addressData.city || '',
            // Set apartment fields as empty for house type
            buildingNo: '',
            buildingName: '',
            unitNo: '',
            floorNo: ''
          };

          resolve(result);
        });

      } else {
        // No building type set - return null as no address found
        return resolve(null);
      }
    });
  });
};

const getLatestOrderAddress = (userId) => {
  return new Promise((resolve, reject) => {
    const orderQuery = `
      SELECT 
        o.id as orderId,
        o.buildingType,
        o.title,
        o.fullName,
        o.phone1,
        o.phone2,
        o.phonecode1,
        o.phonecode2,
        o.longitude,
        o.latitude,
        o.createdAt,
        p.deliveredTime
      FROM orders o
      INNER JOIN processorders p ON p.orderId = o.id
      WHERE o.userId = ?
        AND o.delivaryMethod = 'Delivery'
        AND o.buildingType IN ('Apartment', 'House')
        AND p.status = 'Delivered'
      ORDER BY p.deliveredTime DESC, o.createdAt DESC
      LIMIT 1
    `;

    collectionofficer.query(orderQuery, [userId], (err, orderResults) => {
      if (err) return reject(err);
      if (orderResults.length === 0) return resolve(null);

      const orderData = orderResults[0];

      if (orderData.buildingType === 'Apartment') {
        const apartmentQuery = `
          SELECT saveAs, buildingNo, buildingName, unitNo, floorNo, houseNo, streetName, city
          FROM orderapartment
          WHERE orderId = ?
          ORDER BY id DESC
          LIMIT 1
        `;
        collectionofficer.query(apartmentQuery, [orderData.orderId], (err, apartmentResults) => {
          if (err) return reject(err);
          if (apartmentResults.length === 0) return resolve(null);

          const addressData = apartmentResults[0];

          // Cross-check against the customer's CURRENT saved apartment addresses,
          // so the boolean reflects reality even if orderapartment.saveAs is stale/empty.
          const matchQuery = `
            SELECT saveAs FROM apartment
            WHERE customerId = ?
              AND buildingNo = ?
              AND buildingName = ?
              AND unitNo = ?
              AND floorNo = ?
              AND streetName = ?
              AND city = ?
            LIMIT 1
          `;
          collectionofficer.query(
            matchQuery,
            [
              userId,
              addressData.buildingNo || '',
              addressData.buildingName || '',
              addressData.unitNo || '',
              addressData.floorNo || '',
              addressData.streetName || '',
              addressData.city || '',
            ],
            (matchErr, matchResults) => {
              if (matchErr) return reject(matchErr);

              const matchedSaveAs = matchResults.length > 0 ? matchResults[0].saveAs : null;
              const isSavedAddress = !!matchedSaveAs || !!addressData.saveAs;

              resolve({
                orderId: orderData.orderId,
                buildingType: 'Apartment',
                saveAs: matchedSaveAs || addressData.saveAs || '',
                isSavedAddress,
                title: orderData.title,
                fullName: orderData.fullName,
                phone1: orderData.phone1,
                phone2: orderData.phone2,
                phonecode1: orderData.phonecode1,
                phonecode2: orderData.phonecode2,
                longitude: orderData.longitude,
                latitude: orderData.latitude,
                buildingNo: addressData.buildingNo || '',
                buildingName: addressData.buildingName || '',
                unitNo: addressData.unitNo || '',
                floorNo: addressData.floorNo || '',
                houseNo: addressData.houseNo || '',
                streetName: addressData.streetName || '',
                city: addressData.city || '',
              });
            }
          );
        });
      } else {
        const houseQuery = `
          SELECT saveAs, houseNo, streetName, city
          FROM orderhouse
          WHERE orderId = ?
          ORDER BY id DESC
          LIMIT 1
        `;
        collectionofficer.query(houseQuery, [orderData.orderId], (err, houseResults) => {
          if (err) return reject(err);
          if (houseResults.length === 0) return resolve(null);

          const addressData = houseResults[0];

          const matchQuery = `
            SELECT saveAs FROM house
            WHERE customerId = ?
              AND houseNo = ?
              AND streetName = ?
              AND city = ?
            LIMIT 1
          `;
          collectionofficer.query(
            matchQuery,
            [userId, addressData.houseNo || '', addressData.streetName || '', addressData.city || ''],
            (matchErr, matchResults) => {
              if (matchErr) return reject(matchErr);

              const matchedSaveAs = matchResults.length > 0 ? matchResults[0].saveAs : null;
              const isSavedAddress = !!matchedSaveAs || !!addressData.saveAs;

              resolve({
                orderId: orderData.orderId,
                buildingType: 'House',
                saveAs: matchedSaveAs || addressData.saveAs || '',
                isSavedAddress,
                title: orderData.title,
                fullName: orderData.fullName,
                phone1: orderData.phone1,
                phone2: orderData.phone2,
                phonecode1: orderData.phonecode1,
                phonecode2: orderData.phonecode2,
                longitude: orderData.longitude,
                latitude: orderData.latitude,
                houseNo: addressData.houseNo || '',
                streetName: addressData.streetName || '',
                city: addressData.city || '',
                buildingNo: '',
                buildingName: '',
                unitNo: '',
                floorNo: '',
              });
            }
          );
        });
      }
    });
  });
};

const getSavedAddressesByCustomerId = (customerId) => {
  return new Promise((resolve, reject) => {
    const apartmentQuery = `
      SELECT 
        id,
        'Apartment' as buildingType,
        saveAs,
        billingTitle as title,
        billingName as fullName,
        billingPhoneCode1 as phonecode1,
        billingPhone1 as phone1,
        billingPhoneCode2 as phonecode2,
        billingPhone2 as phone2,
        longitude,
        latitude,
        buildingNo,
        buildingName,
        unitNo,
        floorNo,
        houseNo,
        streetName,
        city
      FROM apartment
      WHERE customerId = ?
    `;

    const houseQuery = `
      SELECT 
        id,
        'House' as buildingType,
        saveAs,
        billingTitle as title,
        billingName as fullName,
        billingPhoneCode1 as phonecode1,
        billingPhone1 as phone1,
        billingPhoneCode2 as phonecode2,
        billingPhone2 as phone2,
        longitude,
        latitude,
        NULL as buildingNo,
        NULL as buildingName,
        NULL as unitNo,
        NULL as floorNo,
        houseNo,
        streetName,
        city
      FROM house
      WHERE customerId = ?
    `;

    collectionofficer.query(apartmentQuery, [customerId], (err, apartmentResults) => {
      if (err) return reject(err);

      collectionofficer.query(houseQuery, [customerId], (err2, houseResults) => {
        if (err2) return reject(err2);

        // Give each row a unique composite key since apartment.id and house.id
        // can collide (both auto-increment independently)
        const combined = [
          ...apartmentResults.map((r) => ({
            ...r,
            addressKey: `apartment_${r.id}`,
          })),
          ...houseResults.map((r) => ({
            ...r,
            addressKey: `house_${r.id}`,
          })),
        ];

        // Sort alphabetically A-Z by saveAs (case-insensitive).
        // Rows with a null/empty saveAs are pushed to the end rather than
        // sorting first, since an unnamed address isn't meaningfully "A".
        combined.sort((a, b) => {
          const aName = (a.saveAs || '').trim();
          const bName = (b.saveAs || '').trim();

          if (!aName && !bName) return 0;
          if (!aName) return 1;
          if (!bName) return -1;

          return aName.localeCompare(bName, undefined, { sensitivity: 'base' });
        });

        resolve(combined);
      });
    });
  });
};

const getRetailOrderByIdDao = async (orderId, userId) => {
  return new Promise((resolve, reject) => {
    if (!orderId || !userId) {
      return reject("Invalid orderId or userId");
    }

    const orderSql = `
      SELECT 
        o.*,
        p.sheduleDate AS scheduleDate, 
        p.status AS processStatus,
        p.discount AS discount,
        p.fullTotal,
        p.deliveryCharge,
        p.isCoupon,
        p.couponType,
        p.curDlvrCharge,
        (p.isCoupon = 1 AND p.couponType LIKE 'Free Delivery') AS isFreeDeliveryCoupon,
        p.invNo AS invoiceNo,
        u.buyerType,
        COALESCE(p.couponValue, 0) AS couponDiscount,
        CASE
          WHEN o.delivaryMethod = 'PICKUP' THEN 'PICKUP'
          WHEN o.delivaryMethod = 'DELIVERY' THEN 'DELIVERY'
          ELSE 'UNKNOWN'
        END AS deliveryType
      FROM orders o
      LEFT JOIN processorders p ON o.id = p.orderId
      LEFT JOIN coupon c ON c.id = p.couponId
      LEFT JOIN marketplaceusers u ON o.userId = u.id

      WHERE p.id = ? AND o.userId = ?
    `;

    const houseSql = `SELECT * FROM orderhouse WHERE orderId = ?`;
    const apartmentSql = `SELECT * FROM orderapartment WHERE orderId = ?`;

    collectionofficer.query(orderSql, [orderId, userId], (err, orders) => {
      if (err) return reject("Error fetching order: " + err);
      if (!orders || orders.length === 0) return reject("Order not found or unauthorized");

      const order = orders[0];

      // Handle Pickup Delivery
      if (order.deliveryType === 'PICKUP') {
        const pickupSql = `SELECT * FROM distributedcenter WHERE id = ?`;

        collectionofficer.query(pickupSql, [order.centerId], (err, centers) => {
          if (err) return reject("Error fetching distributed center: " + err);
          if (!centers || centers.length === 0) return reject("Distributed center not found");

          const center = centers[0];

          order.pickupInfo = {
            centerId: center.id,
            centerName: center.centerName || center.name || "Unknown",
            contact01: center.contact01 || center.phone || "Not Available",
            address: {
              street: center.street || "",
              city: center.city || "",
              district: center.district || "",
              province: center.province || "",
              country: center.country || "",
              zipCode: center.zipCode || ""
            },
            pickupPerson: {
              fullName: order.fullName || "Not specified",
              phoneCode: order.phoneCode || "+94", // fallback default
              phone1: order.phone1 || "Not provided",
              phone2: order.phone2 || "Not provided"
            }
          };

          return resolve(order);
        });

        // Handle Delivery
      } else if (order.deliveryType === 'DELIVERY') {
        if (order.buildingType === 'House') {
          collectionofficer.query(houseSql, [order.id], (err, result) => {
            if (err) return reject("Error fetching house delivery: " + err);
            if (!result || result.length === 0) return reject("House delivery address not found");

            order.deliveryInfo = {
              buildingType: 'House',
              ...result[0]
            };
            return resolve(order);
          });

        } else if (order.buildingType === 'Apartment') {
          collectionofficer.query(apartmentSql, [order.id], (err, result) => {
            if (err) return reject("Error fetching apartment delivery: " + err);
            if (!result || result.length === 0) return reject("Apartment delivery address not found");

            const apartmentDetails = result[0]; // Get the apartment delivery details

            order.deliveryInfo = {
              // Delivery address from apartment details
              buildingType: apartmentDetails.buildingType || 'Apartment',
              houseNo: apartmentDetails.houseNo || '--',
              street: apartmentDetails.streetName || '--',
              city: apartmentDetails.city || '--',
              buildingNo: apartmentDetails.buildingNo || '--',
              buildingName: apartmentDetails.buildingName || '--',
              flatNo: apartmentDetails.unitNo || '--',
              floorNo: apartmentDetails.floorNo || '--',
              // Receiving person information from retailorder
              fullName: order.fullName || '--',
              discount: order.discount || 0,
              phone: order.phone1
                ? `+${order.phonecode1 || ''} ${order.phone1}`
                : order.userPhoneNumber
                  ? `+${order.userPhoneCode || ''} ${order.userPhoneNumber}`
                  : 'N/A', // Use retailorder phone, fallback to marketplaceusers
            };
            // Debug log to check deliveryInfo
            console.log('deliveryInfo at 03:40 PM +0530, May 27, 2025:', order.deliveryInfo);
            // Remove the old deliveryAddress field to avoid redundancy
            delete order.deliveryAddress;
            resolve(order);
          });

        } else {
          return reject("Invalid buildingType for delivery");
        }

      } else {
        return resolve(order); // Unknown delivery method
      }
    });
  });
};

const getOrderPackageDetailsDao = async (orderId) => {
  return new Promise((resolve, reject) => {
    if (!orderId) {
      return reject(new Error("Invalid orderId"));
    }

    const sql = `
      SELECT 
        op.id AS orderPackageId,    -- unique row for each package instance in the order
        op.packageId,
        op.qty AS packageQty,       -- quantity of this package in the order
        mp.displayName,
        mp.useOfPack,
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
            )) * op.qty AS productPrice,
        pd.qty AS itemQty,
        pt.typeName
      FROM orderpackage op
      JOIN marketplacepackages mp ON op.packageId = mp.id
      JOIN packagedetails pd ON mp.id = pd.packageId
      JOIN producttypes pt ON pd.productTypeId = pt.id
      WHERE op.orderId = ?
      ORDER BY (mp.useOfPack = 'Add-on'), op.id
    `;

    collectionofficer.query(sql, [orderId], (err, results) => {
      if (err) {
        return reject(new Error("Database error: " + err.message));
      }

      // First group by orderPackageId to get package details with products
      const groupedPackages = {};

      results.forEach(row => {
        const key = row.orderPackageId;

        if (!groupedPackages[key]) {
          groupedPackages[key] = {
            packageId: row.packageId,
            displayName: row.displayName,
            isAddon: row.useOfPack === 'Add-on',
            productPrice: parseFloat(row.productPrice || '0'),
            packageQty: parseInt(row.packageQty || '1'),
            products: []
          };
        }

        groupedPackages[key].products.push({
          typeName: row.typeName,
          qty: parseInt(row.itemQty || '1')
        });
      });

      // Now create separate entries for each package quantity
      const packages = [];

      Object.values(groupedPackages).forEach(pack => {
        const pricePerPackage = pack.productPrice / (pack.packageQty || 1);
        // Create separate entries based on packageQty
        for (let i = 0; i < pack.packageQty; i++) {
          packages.push({
            packageId: pack.packageId,
            displayName: pack.displayName,
            isAddon: pack.isAddon,
            productPrice: `Rs. ${pricePerPackage.toFixed(2)}`,
            products: pack.products.map(p => ({
              typeName: p.typeName,
              qty: String(p.qty).padStart(2, '0'),
            }))
          });
        }
      });

      resolve(packages);
    });
  });
};

const getOrderAdditionalItemsDao = async (processOrderId) => {
  console.log("getOrderAdditionalItemsDao called with processOrderId:", processOrderId);

  return new Promise((resolve, reject) => {
    if (!processOrderId) {
      return reject(new Error("Invalid processOrderId"));
    }

    // CORRECTED: Join on cv.id instead of cv.cropGroupId
    const sql = `
      SELECT
        oai.qty,
        oai.unit,
        oai.price,    
        oai.discount,
        mi.displayName,
        cv.image,
        oai.productId,
        mi.varietyId,
        cv.id as cropVarietyId,
        cv.cropGroupId
      FROM orderadditionalitems oai
      JOIN processorders po ON po.id = oai.proOrderId
      JOIN marketplaceitems mi ON oai.productId = mi.id
      LEFT JOIN plant_care.cropvariety cv ON mi.varietyId = cv.id
      WHERE po.id = ?
      ORDER BY oai.id
    `;

    console.log("Executing corrected query:", sql);
    console.log("With processOrderId:", processOrderId);

    collectionofficer.query(sql, [processOrderId], (err, results) => {
      if (err) {
        console.error("Database error:", err);
        return reject(new Error("Database error: " + err.message));
      }

      console.log("Query results count:", results?.length || 0);
      console.log("Query results:", JSON.stringify(results, null, 2));

      resolve(results || []);
    });
  });
};

const getRetailOrderInvoiceByOrderIdDao = async (processOrderId, userId) => {
  return new Promise((resolve, reject) => {
    if (!processOrderId || !userId) {
      return reject(new Error('Invalid processOrderId or userId'));
    }

    const invoiceQuery = `
      SELECT 
        o.id AS actualOrderId,
        o.centerId,
        o.ordType AS ordType,
        o.delivaryMethod AS deliveryMethod,
        po.discount AS orderDiscount,
        o.createdAt AS invoiceDate,
        po.sheduleDate AS scheduledDate,
        o.buildingType,
        po.fulltotal AS fullTotal,
        po.isCoupon,
        po.couponValue,
        po.couponType,
        po.id AS processOrderId,
        po.invNo AS invoiceNumber,
        po.paymentMethod AS paymentMethod,
        po.amount AS processOrderAmount,
        po.isPaid,
        po.creditPaid,
        po.moneyPaid,
        po.deliveryCharge AS processDeliveryCharge,
        po.curDlvrCharge,
        po.status AS orderStatus,
        COALESCE(mu.isDashUser, 0) AS isDashUser
      FROM processorders po
      INNER JOIN orders o ON po.orderId = o.id
      LEFT JOIN marketplaceusers mu ON o.userId = mu.id
      WHERE po.id = ? AND o.userId = ?
    `;

    collectionofficer.query(invoiceQuery, [processOrderId, userId], (err, invoiceResult) => {
      if (err) return reject(new Error("Invoice query error: " + err));
      if (!invoiceResult || invoiceResult.length === 0) return resolve(null);

      const invoice = invoiceResult[0];
      const actualOrderId = invoice.actualOrderId;

      const familyPackItemsQuery = `
          SELECT 
            op.id,
            mp.id AS packageId,
            mp.displayName AS name,
            mp.packageFee AS unitPrice,
            op.qty AS quantity,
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

      // unitPrice is always calculated per 1 kg (for weight units):
      //   kg -> normalPrice / qty                (2 kg, 300   => 150 per kg)
      //   g  -> normalPrice / (qty / 1000)       (500 g, 150  => 300 per kg)
      //   any other unit (e.g. items) -> normalPrice / qty (price per 1 unit)
      const additionalItemsQuery = `
        SELECT
          oai.id,
          mi.displayName AS name,
          oai.unit,
          oai.qty AS quantity,
          oai.price AS price,
          oai.normalPrice AS amount,
          CASE
            WHEN oai.qty IS NULL OR oai.qty <= 0 THEN 0
            WHEN LOWER(TRIM(oai.unit)) = 'kg' THEN ROUND(oai.normalPrice / oai.qty, 2)
            WHEN LOWER(TRIM(oai.unit)) = 'g'  THEN ROUND(oai.normalPrice / (oai.qty / 1000), 2)
            ELSE ROUND(oai.normalPrice / oai.qty, 2)
          END AS unitPrice,
          oai.discount AS itemDiscount,
          oai.normalPrice AS finalPrice,
          pc.image AS image
        FROM orderadditionalitems oai
        JOIN marketplaceitems mi ON oai.productId = mi.id
        LEFT JOIN (
          SELECT cropGroupId, MIN(image) AS image
          FROM plant_care.cropvariety
          GROUP BY cropGroupId
        ) pc ON mi.varietyId = pc.cropGroupId
        WHERE oai.proOrderId = ?
      `;

      const billingQuery = `
        SELECT 
          o.title,
          o.fullName,
          o.phonecode1 AS phoneCode1,
          o.phone1,
          o.buildingType,
          mu.email,
          COALESCE(oh.houseNo, oa.houseNo, 'N/A') AS houseNo,
          COALESCE(oh.streetName, oa.streetName, 'N/A') AS street,
          COALESCE(oh.city, oa.city, 'N/A') AS city,
          oa.buildingNo,
          oa.buildingName,
          oa.unitNo AS flatNo,
          oa.floorNo
        FROM orders o
        LEFT JOIN marketplaceusers mu ON o.userId = mu.id
        LEFT JOIN orderhouse oh ON o.id = oh.orderId
        LEFT JOIN orderapartment oa ON o.id = oa.orderId
        WHERE o.id = ?
        LIMIT 1 
      `;

      const isDashUser = Number(invoice.isDashUser) === 1;

      Promise.all([
        // Packages are fetched for ALL users (dash users can order packages too)
        new Promise((res, rej) => {
          collectionofficer.query(familyPackItemsQuery, [processOrderId], (err, result) => {
            if (err) return rej(new Error("Family pack query error: " + err));
            res(result || []);
          });
        }),
        new Promise((res, rej) => {
          collectionofficer.query(additionalItemsQuery, [processOrderId], (err, result) => {
            if (err) return rej(new Error("Additional items query error: " + err));
            res(result || []);
          });
        }),
        new Promise((res, rej) => {
          collectionofficer.query(billingQuery, [actualOrderId], (err, result) => {
            if (err) return rej(new Error("Billing query error: " + err));
            res(result?.[0] || {});
          });
        })
      ]).then(async ([familyPackItems, additionalItems, billingInfo]) => {

        const isPickup = (invoice.deliveryMethod || '').toUpperCase() === 'PICKUP';

        // Check if coupon type is Free Delivery (handles both spellings)
        const isFreeDeliveryCoupon =
          invoice.isCoupon &&
          (invoice.couponType === 'Free Delivery' || invoice.couponType === 'Free Delivary');

        const usesCurrentChargeStatus = ['delivered', 'return', 'return received'].includes(
          String(invoice.orderStatus || '').trim().toLowerCase()
        );
        const useCurrentCharge =
          usesCurrentChargeStatus && !isFreeDeliveryCoupon && invoice.curDlvrCharge != null;

        const deliveryFee = parseFloat(
          (useCurrentCharge ? invoice.curDlvrCharge : invoice.processDeliveryCharge) || 0
        ).toFixed(2);

        const pickupInfo = await getPickupInfo(isPickup, invoice.centerId);

        // ---- Packages (one entry per qty) ----
        const processedFamilyPackItems = [];
        if (Array.isArray(familyPackItems)) {
          familyPackItems.forEach(item => {
            const qty = parseInt(item.quantity) || 1;
            const unitPrice = (parseFloat(item.amount) || 0) / qty;

            for (let i = 0; i < qty; i++) {
              processedFamilyPackItems.push({
                id: `${item.id}_${i + 1}`,
                originalId: item.id,
                packageId: item.packageId,
                name: item.name || "Family Pack",
                unitPrice: unitPrice,
                quantity: 1,
                amount: unitPrice
              });
            }
          });
        }

        const packageDetailsMap = await getPackageDetailsForProcessedItems(processedFamilyPackItems);

        // ---- Totals (ORDER MATTERS: declare before use) ----
        const familyPackTotal = processedFamilyPackItems
          .reduce((sum, i) => sum + parseFloat(i.amount || 0), 0).toFixed(2);

        const additionalItemsTotal = Array.isArray(additionalItems)
          ? additionalItems.reduce((sum, i) => sum + parseFloat(i.finalPrice || 0), 0).toFixed(2)
          : '0.00';

        const additionalItemsPriceSum = Array.isArray(additionalItems)
          ? additionalItems.reduce((sum, item) => sum + parseFloat(item.price || 0), 0)
          : 0;

        // serviceFee (dash users) =
        //   processorders.fulltotal
        //   - SUM(orderadditionalitems.price)
        //   - package total
        //   - processorders.deliveryCharge
        const serviceFee = isDashUser
          ? Math.max(
            parseFloat(invoice.fullTotal || 0) -
            additionalItemsPriceSum -
            parseFloat(familyPackTotal) -
            parseFloat(invoice.processDeliveryCharge || 0),
            0
          ).toFixed(2)
          : '0.00';

        const orderDiscount = parseFloat(invoice.orderDiscount || 0).toFixed(2);
        const couponDiscount = invoice.isCoupon && invoice.couponValue
          ? parseFloat(invoice.couponValue || 0).toFixed(2)
          : '0.00';

        const calculatedGrandTotal = (
          parseFloat(additionalItemsTotal) +
          parseFloat(familyPackTotal) +
          (isDashUser ? parseFloat(serviceFee) : 0) +
          parseFloat(deliveryFee || 0) -
          parseFloat(orderDiscount) -
          parseFloat(couponDiscount)
        ).toFixed(2);

        let formattedDeliveryMethod = invoice.deliveryMethod || 'N/A';
        if (formattedDeliveryMethod.toUpperCase() === 'PICKUP') {
          formattedDeliveryMethod = 'Instore Pickup';
        } else if (formattedDeliveryMethod.toUpperCase() === 'DELIVERY') {
          formattedDeliveryMethod = 'Home Delivery';
        }

        const invoiceData = {
          invoiceNumber: invoice.invoiceNumber || `INV-${new Date(invoice.invoiceDate).getFullYear()}-${String(processOrderId).padStart(3, '0')}`,
          ordType: invoice.ordType || null,
          invoiceDate: invoice.invoiceDate || 'N/A',
          scheduledDate: invoice.scheduledDate || 'N/A',
          deliveryMethod: formattedDeliveryMethod,
          paymentMethod: invoice.paymentMethod || 'N/A',
          isPaid: invoice.isPaid,
          creditPaid: invoice.creditPaid,
          moneyPaid: invoice.moneyPaid,
          amountDue: `Rs. ${parseFloat(invoice.fullTotal || 0).toFixed(2)}`,
          isFreeDeliveryCoupon: !!isFreeDeliveryCoupon,
          isDashUser: isDashUser,
          serviceFee: `Rs. ${serviceFee}`,
          familyPackItems: processedFamilyPackItems.map(item => ({
            id: item.id,
            name: item.name,
            unitPrice: `Rs. ${parseFloat(item.unitPrice).toFixed(2)}`,
            quantity: String(item.quantity).padStart(2, '0'),
            amount: `Rs. ${parseFloat(item.amount).toFixed(2)}`,
            packageDetails: packageDetailsMap[item.originalId] || []
          })),
          additionalItems: Array.isArray(additionalItems)
            ? additionalItems.map(item => ({
              id: item.id,
              name: item.name || "Unknown",
              unit: item.unit || "Unknown",
              // price per 1 kg (calculated in SQL from qty, unit and normalPrice)
              unitPrice: `Rs. ${parseFloat(item.unitPrice || 0).toFixed(2)}`,
              // quantity as ordered, in the ordered unit (e.g. 2 kg, 500 g)
              quantity: String(item.quantity || 0).padStart(2, '0'),
              amount: `Rs. ${parseFloat(item.finalPrice || 0).toFixed(2)}`,
              image: item.image || null
            }))
            : [],
          familyPackTotal: `Rs. ${familyPackTotal}`,
          additionalItemsTotal: `Rs. ${additionalItemsTotal}`,
          deliveryFee: `Rs. ${deliveryFee || '0.00'}`,
          discount: `Rs. ${orderDiscount}`,
          couponDiscount: `Rs. ${couponDiscount}`,
          grandTotal: `Rs. ${calculatedGrandTotal}`,
          billingInfo: formatBillingInfo(billingInfo),
          pickupInfo: pickupInfo
        };

        resolve({ status: true, invoice: invoiceData });

      }).catch(err => reject(err));
    });
  });
};

// Modified helper function to get package details for processed items
const getPackageDetailsForProcessedItems = (processedFamilyPackItems) => {
  return new Promise((resolve, reject) => {
    const packageDetailsMap = {};

    if (!Array.isArray(processedFamilyPackItems) || processedFamilyPackItems.length === 0) {
      return resolve(packageDetailsMap);
    }

    // Get unique package IDs to avoid duplicate queries
    const uniquePackageIds = [...new Set(processedFamilyPackItems.map(item => item.packageId))];

    const packageDetailsQuery = `
      SELECT 
        pd.packageId,
        pt.id AS productTypeId,
        pt.typeName,
        pd.qty
      FROM packagedetails pd
      JOIN producttypes pt ON pd.productTypeId = pt.id
      WHERE pd.packageId = ?
    `;

    const promises = uniquePackageIds.map(packageId => {
      return new Promise((res, rej) => {
        collectionofficer.query(packageDetailsQuery, [packageId], (err, details) => {
          if (err) return rej("Package details query error: " + err);

          // Map details to all original IDs that have this packageId
          processedFamilyPackItems.forEach(item => {
            if (item.packageId === packageId) {
              packageDetailsMap[item.originalId] = details || [];
            }
          });

          res();
        });
      });
    });

    Promise.all(promises)
      .then(() => resolve(packageDetailsMap))
      .catch(reject);
  });
};

const getDeliveryCharge = (isPickup, hasDeliveryItems, city, isFreeDelivery = false) => {
  return new Promise((resolve) => {
    // Free delivery coupon overrides all other logic
    if (isFreeDelivery) {
      return resolve('0.00');
    }

    if (isPickup || !hasDeliveryItems) {
      return resolve('0.00');
    }

    if (!city || city === 'N/A') {
      return resolve('50.00');
    }

    const deliveryChargeQuery = `SELECT charge FROM deliverycharge WHERE LOWER(city) LIKE LOWER(?)`;
    collectionofficer.query(deliveryChargeQuery, [`%${city}%`], (err, chargeResult) => {
      if (err || !chargeResult || chargeResult.length === 0) {
        return resolve('50.00');
      }
      const charge = parseFloat(chargeResult[0].charge || 50.00).toFixed(2);
      resolve(charge);
    });
  });
};

// Helper function to get pickup info
const getPickupInfo = (isPickup, centerId) => {
  return new Promise((resolve) => {
    if (!isPickup || !centerId) {
      return resolve(null);
    }

    const pickupCenterQuery = `SELECT * FROM distributedcenter WHERE id = ?`;
    collectionofficer.query(pickupCenterQuery, [centerId], (err, centers) => {
      if (err || !centers || centers.length === 0) {
        return resolve(null);
      }
      const center = centers[0];
      resolve({
        centerId: center.id,
        centerName: center.centerName || center.name || "Unknown",
        contact01: center.contact01 || center.phone || "Not Available",
        address: {
          street: center.street || "",
          city: center.city || "",
          district: center.district || "",
          province: center.province || "",
          country: center.country || "",
          zipCode: center.zipCode || ""
        }
      });
    });
  });
};

// Helper function to format billing info
const formatBillingInfo = (billingInfo) => {
  return {
    title: billingInfo.title || "N/A",
    fullName: billingInfo.fullName || "N/A",
    email: billingInfo.email || "N/A",
    buildingType: billingInfo.buildingType || "N/A",
    houseNo: billingInfo.houseNo || "N/A",
    street: billingInfo.street || "N/A",
    city: billingInfo.city || "N/A",
    buildingName: billingInfo.buildingName || null,
    buildingNo: billingInfo.buildingNo || null,
    flatNo: billingInfo.flatNo || null,
    floorNo: billingInfo.floorNo || null,
    phone: billingInfo.phone1
      ? `+${(billingInfo.phoneCode1 || '').replace(/^\+/, '')} ${billingInfo.phone1}`
      : "N/A"
  };
};


const getAvailablePromosDao = async (today) => {
  const [rows] = await collectionofficer.promise().query(
    `SELECT id, code, type, percentage, fixDiscount, applicatedTo, checkLimit, priceLimit,
            DATE_FORMAT(endDate, '%Y-%m-%d') AS endDay
       FROM coupon
      WHERE category = 'Promos'
        AND code IS NOT NULL
        AND COALESCE(status, '') <> 'Disabled'
        AND (startDate IS NULL OR DATE(startDate) <= ?)
        AND (endDate   IS NULL OR DATE(endDate)   >= ?)
      ORDER BY createdAt DESC
      LIMIT 20`,
    [today, today]
  );
  return rows;
};

const getUserUsedCouponIdsDao = async (userId) => {
  const [rows] = await collectionofficer.promise().query(
    `SELECT DISTINCT used.couponId
       FROM (SELECT id AS processOrderId, couponId FROM processorders
             UNION
             SELECT orderId, couponId FROM ordercoupon) used
       JOIN processorders po ON po.id = used.processOrderId
       JOIN orders o ON o.id = po.orderId
       JOIN marketplaceusers u ON u.id = o.userId
      WHERE used.couponId IS NOT NULL
        AND (
          u.id = ?
          OR (u.email IS NOT NULL
              AND u.email = (SELECT email FROM marketplaceusers WHERE id = ?))
        )`,
    [userId, userId]
  );
  return rows.map((r) => r.couponId);
};

const CONFIRM_BEFORE_LABEL = "6:00 PM";
const DASH_RETAIL_SERVICE_FEE = 180;

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const toNum = (v) => parseFloat(v) || 0;

const findSameDayConfirmedOrder = async (queryable, processOrderId, scheduleDate = null) => {
  const [rows] = await queryable.query(
    `
    SELECT o2.ordType
    FROM processorders po
    INNER JOIN orders o ON o.id = po.orderId
    INNER JOIN orders o2 ON o2.userId = o.userId
    INNER JOIN processorders po2 ON po2.orderId = o2.id
    WHERE po.id = ?
      AND o.ordType = 'Regular'
      AND LOWER(COALESCE(o.delivaryMethod, '')) <> 'pickup'
      AND po2.id <> po.id
      AND DATE(po2.sheduleDate) = DATE(COALESCE(?, po.sheduleDate))
      AND po2.status = 'Ordered'
      AND COALESCE(po2.isConfirmed, 0) = 1
      AND o2.ordType = 'Subscription'
    ORDER BY po2.id ASC
    LIMIT 1
    `,
    [processOrderId, scheduleDate]
  );
  return rows.length ? rows[0].ordType || "Regular" : null;
};

const getOrderConfirmationDao = async (processOrderId, userId, buyerType, options = {}) => {
  if (!processOrderId || !userId) {
    throw new Error("Invalid processOrderId or userId");
  }

  const db = collectionofficer.promise();

  // ---------- 1. Order header ----------
  const [orderRows] = await db.query(
    `
    SELECT
      o.id AS orderId,
      o.delivaryMethod, o.buildingType, o.centerId,
      o.title, o.fullName, o.phonecode1, o.phone1, o.phonecode2, o.phone2,
      o.sheduleTime, po.isCoupon, po.couponType, po.couponValue, po.deliveryCharge,
      o.orderApp, o.ordType,
      (SELECT os.packPrice FROM ordersubcriptions os WHERE os.orderId = o.id LIMIT 1) AS subscriptionPackPrice,
      (SELECT DATE_FORMAT(DATE_ADD(os.lastSheduleDate, INTERVAL 1 DAY), '%Y-%m-%d') FROM ordersubcriptions os WHERE os.orderId = o.id LIMIT 1) AS subscriptionEndDate,
      DATE_FORMAT(DATE_ADD(o.createdAt, INTERVAL 330 MINUTE), '%M %e, %Y') AS placedDate,
      DATE_FORMAT(DATE_ADD(o.createdAt, INTERVAL 330 MINUTE), '%l:%i %p') AS placedTime,
      po.id AS processOrderId, po.invNo, po.status, po.paymentMethod, po.isPaid,
      po.isConfirmed,
      po.amount AS originalAmount,
      po.creditPaid, po.moneyPaid,
      DATE_FORMAT(po.sheduleDate, '%M %e, %Y') AS scheduleDate
    FROM processorders po
    INNER JOIN orders o ON o.id = po.orderId
    WHERE po.id = ? AND o.userId = ?
    LIMIT 1
  `,
    [processOrderId, userId]
  );

  if (!orderRows.length) return null;
  const order = orderRows[0];

  if (options.asNewDelivery) {
    Object.assign(order, {
      isPaid: 0,
      isConfirmed: 0,
      creditPaid: 0,
      moneyPaid: 0,
      originalAmount: 0,
      isCoupon: 0,
      couponType: null,
      couponValue: 0,
    });
  }

  const isPickup = (order.delivaryMethod || "").toLowerCase() === "pickup";
  const isFreeDelivery =
    !!order.isCoupon && /free\s*deliv/i.test(order.couponType || "");

  // Subscription deliveries are prepaid at the plan price (ordersubcriptions.packPrice)
  const isSubscription = order.ordType === "Subscription";

  // ---------- 2. Packages (price = marketplacepackages live) ----------
  const [pkgRows] = await db.query(
    `
    SELECT
      op.id AS orderPackageId,
      op.qty AS packageQty,
      mp.displayName,
      mp.packageFee AS price,
      mp.useOfPack,
      pt.typeName,
      pd.qty AS itemQty
    FROM orderpackage op
    JOIN marketplacepackages mp ON mp.id = op.packageId
    LEFT JOIN packagedetails pd ON pd.packageId = mp.id
    LEFT JOIN producttypes pt ON pt.id = pd.productTypeId
    WHERE op.orderId = ?
    ORDER BY (mp.useOfPack = 'Add-on'), op.id, pt.typeName
    `,
    [processOrderId]
  );

  const groupedPackages = new Map();
  pkgRows.forEach((row) => {
    if (!groupedPackages.has(row.orderPackageId)) {
      groupedPackages.set(row.orderPackageId, {
        name: row.displayName,
        // Subscription: main = ordersubcriptions.packPrice, add-on = its packageFee
        price: round2(toNum(
          isSubscription && row.useOfPack !== "Add-on" ? order.subscriptionPackPrice : row.price
        )),
        qty: parseInt(row.packageQty, 10) || 1,
        items: [],
      });
    }
    if (row.typeName) {
      groupedPackages
        .get(row.orderPackageId)
        .items.push({ name: row.typeName, qty: parseInt(row.itemQty, 10) || 1 });
    }
  });


  const packages = [];
  groupedPackages.forEach((pkg, orderPackageId) => {
    for (let i = 0; i < pkg.qty; i++) {
      packages.push({
        id: `${orderPackageId}_${i + 1}`,
        name: pkg.name,
        price: pkg.price,
        items: pkg.items,
      });
    }
  });

  // ---------- 3. Additional items (price = marketplaceitems live) ----------
  const [itemRows] = await db.query(
    `
    SELECT
      oai.id, oai.qty, oai.unit,
      mi.displayName, mi.normalPrice, mi.discount,
      cv.image
    FROM orderadditionalitems oai
    JOIN marketplaceitems mi ON mi.id = oai.productId
    LEFT JOIN plant_care.cropvariety cv ON cv.id = mi.varietyId
    WHERE oai.proOrderId = ?
       OR (oai.proOrderId IS NULL AND oai.orderId = ?)
    ORDER BY oai.id
    `,
    [processOrderId, order.orderId]
  );

  let itemDiscountTotal = 0;
  const additionalItems = itemRows.map((row) => {
    const qty = toNum(row.qty);
    const unit = (row.unit || "kg").toLowerCase();
    const qtyInKg = unit === "g" ? qty / 1000 : qty; // prices per kg

    const amount = round2(toNum(row.normalPrice) * qtyInKg);
    itemDiscountTotal += toNum(row.discount) * qtyInKg;

    return {
      id: String(row.id),
      name: row.displayName,
      image: row.image || null,
      qty,
      unit,
      amount,
    };
  });

  // ---------- 4. Calculation (single source of truth) ----------
  const packagesTotal = round2(packages.reduce((s, p) => s + p.price, 0));
  const alaCarteTotal = round2(additionalItems.reduce((s, i) => s + i.amount, 0));
  const couponDiscount = order.isCoupon && !isFreeDelivery ? round2(toNum(order.couponValue)) : 0;
  const baseDeliveryFee = isPickup || isFreeDelivery ? 0 : round2(toNum(order.deliveryCharge));
  const sameDayOrderType =
    !isSubscription && baseDeliveryFee > 0
      ? await findSameDayConfirmedOrder(db, processOrderId, options.scheduleDate || null)
      : null;
  const deliveryFee = sameDayOrderType ? 0 : baseDeliveryFee;

  // SERVICE FEE (Dash only)
  const isDashOrder = (order.orderApp || "").trim().toLowerCase() === "dash";
  const isWholesale = (buyerType || "").trim().toLowerCase() === "wholesale";

  let serviceFee = 0;
  if (isDashOrder) {
    serviceFee = isWholesale ? 0 : DASH_RETAIL_SERVICE_FEE; // Dash Retail = 180, Dash Wholesale = 0
  }

  const currentSubtotal = round2(packagesTotal + alaCarteTotal + baseDeliveryFee + serviceFee);

  const total = Math.max(
    round2(packagesTotal + alaCarteTotal - itemDiscountTotal - couponDiscount + deliveryFee + serviceFee),
    0
  );

  const creditPaidForCheck = round2(toNum(order.creditPaid));
  const creditAppliedForCheck = round2(Math.min(creditPaidForCheck, total));
  const isFullyCreditOrder =
    creditAppliedForCheck > 0 && total - creditAppliedForCheck <= 0.01;

  const packagePriceAdjustment =
    !isFullyCreditOrder && packages.length
      ? Math.max(round2(toNum(order.originalAmount) - currentSubtotal), 0)
      : 0;
  const discount = round2(itemDiscountTotal + packagePriceAdjustment);

  // ---------- 5. Already paid + payment type ----------
  const method = (order.paymentMethod || "").toLowerCase();
  const isCard = method === "card";
  const isPaid = Number(order.isPaid) === 1;
  const isConfirmed = Number(order.isConfirmed) === 1;

  const creditPaid = round2(toNum(order.creditPaid));
  const creditApplied = round2(Math.min(creditPaid, total));

  const paidByCard = isCard && isPaid ? round2(toNum(order.moneyPaid)) : 0;
  const paidByCash = !isCard && isPaid ? Math.max(round2(total - creditApplied), 0) : 0;

  const amountDue = Math.max(round2(total - creditApplied - paidByCard - paidByCash), 0);

  const refundAmount = Math.max(round2(creditPaid + paidByCard + paidByCash - total), 0);

  const fullyCoveredByCredit = creditApplied > 0 && total - creditApplied <= 0.01;

  let paymentType;
  if (fullyCoveredByCredit) paymentType = "FULLY_CREDIT";
  else if (isCard) paymentType = creditApplied > 0 ? "CARD_CREDIT" : "CARD";
  else paymentType = creditApplied > 0 ? "CASH_CREDIT" : isPickup ? "COP" : "COD";

  // ---------- 6. Delivery address / pickup center ----------
  let address;
  let pickupCenter;

  if (isPickup) {
    const [centers] = await db.query(
      `SELECT centerName, city, district, province FROM distributedcenter WHERE id = ? LIMIT 1`,
      [order.centerId]
    );
    if (centers.length) {
      pickupCenter = {
        name: centers[0].centerName,
        city: centers[0].city,
        district: centers[0].district,
        province: centers[0].province,
      };
    }
  } else {
    const isApartment = (order.buildingType || "").toLowerCase() === "apartment";
    const table = isApartment ? "orderapartment" : "orderhouse";
    const [addrRows] = await db.query(
      `SELECT * FROM ${table} WHERE orderId = ? ORDER BY id DESC LIMIT 1`,
      [order.orderId]
    );
    if (addrRows.length) {
      const a = addrRows[0];
      address = {
        buildingType: isApartment ? "Apartment" : "House",
        buildingNo: a.buildingNo || undefined,
        buildingName: a.buildingName || undefined,
        unitNo: a.unitNo || undefined,
        floorNo: a.floorNo || undefined,
        houseNo: a.houseNo || undefined,
        streetName: a.streetName || undefined,
        city: a.city || undefined,
      };
    }
  }

  const formatPhone = (code, phone) =>
    phone ? `+${String(code || "").replace(/^\+/, "")} ${phone}`.replace("+ ", "+") : null;

  const placedAt = `${order.placedTime} on ${order.placedDate}`;

  // ---------- 7. Response (frontend OrderConfirmationData match) ----------
  const summary = isSubscription ? {
    fulfillmentType: "delivery",
    paymentType: "PREPAID",
    isSubscription: true,
    packageName: packages[0]?.name,
    packagesTotal,
    deliveryFee: 0,
    total: packagesTotal,
    subscriptionEndDate: order.subscriptionEndDate || null,
  } : {
    fulfillmentType: isPickup ? "pickup" : "delivery",
    paymentType,
    ...(packagesTotal > 0 && { packagesTotal }),
    ...(alaCarteTotal > 0 && { alaCarteTotal }),
    ...(discount > 0 && { discount }),
    ...(couponDiscount > 0 && { couponDiscount }),
    ...(!isPickup && { deliveryFee }),
    ...(sameDayOrderType && {
      deliveryFeeWaived: baseDeliveryFee,
      freeDeliveryOrderType: sameDayOrderType === "Subscription" ? "subscription" : "regular",
    }),
    ...(isDashOrder && { serviceFee }),
    ...(isFreeDelivery && { couponApplied: true }),
    total,
    ...(creditPaid > 0 && { creditApplied: creditPaid }),
    ...(isCard && !fullyCoveredByCredit && { chargeAmount: amountDue }),
    ...(refundAmount > 0 && { refundAmount }),
    ...(order.ordType === "Regular" && isPaid && toNum(order.originalAmount) > 0 && {
      cancelRefundAmount: round2(toNum(order.originalAmount)),
    }),
  };

  return {
    isConfirmed,
    invoiceNumber: order.invNo,
    placedAt,
    statusLabel: order.status,
    confirmBefore: CONFIRM_BEFORE_LABEL,
    schedule: {
      date: order.scheduleDate,
      timeSlot: order.sheduleTime,
    },
    summary,
    details: {
      invoiceNumber: order.invNo,
      statusLabel: order.status,
      placedDate: order.placedDate,
      scheduledDate: order.scheduleDate,
      scheduledTime: order.sheduleTime,
      receiver: {
        name: [order.title, order.fullName].filter(Boolean).join(". "),
        phones: [
          formatPhone(order.phonecode1, order.phone1),
          formatPhone(order.phonecode2, order.phone2),
        ].filter(Boolean),
      },
      address,
      pickupCenter,
      packages,
      additionalItems,
      itemsSaved: isSubscription ? 0 : discount,
    },
  };
};

const POPUP_TIMEZONE = "Asia/Colombo";
const POPUP_UTC_OFFSET = "+05:30";

const POPUP_OPEN_HOUR = 8;
const POPUP_CLOSE_HOUR = 18;
// true = popup open all day.
const POPUP_IGNORE_TIME_WINDOW = false;

const POPUP_ORDER_STATUS = "Ordered";
const POPUP_IS_CONFIRMED_VALUE = 0;

// const POPUP_SCHEDULE_DAYS_AHEAD_RETAIL = 3;
// const POPUP_SCHEDULE_DAYS_AHEAD_WHOLESALE = 2;

// const getScheduleDaysAhead = (buyerType, isPackage) => {
//   if (isPackage === 0) return 2;

//   return buyerType === "Wholesale"
//     ? POPUP_SCHEDULE_DAYS_AHEAD_WHOLESALE
//     : POPUP_SCHEDULE_DAYS_AHEAD_RETAIL;
// };

const pad2 = (n) => String(n).padStart(2, "0");

const getColomboSecondsOfDay = (now = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: POPUP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parseInt(parts.find((p) => p.type === type).value, 10);
  return get("hour") * 3600 + get("minute") * 60 + get("second");
};

const getColomboDateString = (now = new Date(), addDays = 0) => {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: POPUP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + addDays);
  return d.toISOString().slice(0, 10);
};

const colomboTimeToDate = (dateStr, hour) =>
  new Date(`${dateStr}T${pad2(hour)}:00:00${POPUP_UTC_OFFSET}`);

const generateAndUploadInvoiceQRCode = async (invNo) => {
  const qrCodeBuffer = await QRCode.toBuffer(invNo, {
    errorCorrectionLevel: "H",
    type: "png",
    width: 300,
    margin: 1,
  });
  return uploadFileToS3(qrCodeBuffer, `qr-${invNo}.png`, "qrcodes/invoices");
};

const SUBSCRIPTION_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const formatScheduleLabel = (dateStr) =>
  new Date(`${dateStr}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

const getSubscriptionDeliveriesOnDate = async (userId, packageDate, alaCarteDate = null) => {
  const [rows] = await collectionofficer.promise().query(
    `
      SELECT
        o.id AS orderId,
        o.ordType,
        o.sheduleType,
        os.id AS subscriptionId,
        x.d AS sheduleDate,
        p.id AS processOrderId,
        p.invNo AS invoiceNumber
      FROM orders o
      JOIN ordersubcriptions os ON os.orderId = o.id
      JOIN (
        SELECT CAST(? AS CHAR(10)) AS d, 'pkg' AS k
        UNION ALL
        SELECT CAST(? AS CHAR(10)) AS d, 'ala' AS k
      ) x ON (
        (x.k = 'pkg' AND (o.ordType = 'Subscription' OR o.isPackage = 1))
        OR (x.k = 'ala' AND o.ordType <> 'Subscription' AND o.isPackage = 0)
      )
      LEFT JOIN processorders p
        ON p.orderId = o.id AND DATE(p.sheduleDate) = x.d
      WHERE o.userId = ?
        AND (o.ordType = 'Subscription' OR (o.ordType = 'Regular' AND o.sheduleType <> 'One Time'))
        AND x.d IS NOT NULL
        AND DATE(os.lastSheduleDate) >= x.d
        AND os.allSheduleDates LIKE CONCAT('%"', x.d, '"%')
        AND NOT EXISTS (
          SELECT 1 FROM orderpauseddates pod
          WHERE pod.orderId = o.id AND DATE(pod.pauseDate) = x.d
        )
       AND os.grpStatus = 'Active'
        AND (p.id IS NULL OR (p.status = 'Ordered' AND COALESCE(p.isConfirmed, 0) = 0))
      ORDER BY o.id ASC, p.id ASC
      LIMIT 1
    `,
    [packageDate, alaCarteDate, userId]
  );
  return rows;
};

const loadSubscriptionDelivery = async (queryable, { orderId, sheduleDate, userId, forUpdate = false }) => {
  if (!SUBSCRIPTION_DATE_RE.test(String(sheduleDate || ""))) {
    throw codedError("NOT_FOUND", "Invalid schedule date");
  }

  const [subs] = await queryable.query(
    `
      SELECT os.id, os.packPrice, os.allSheduleDates,
             -- one delivery = main + add-ons (allPackPrice)
             COALESCE(os.allPackPrice, 0) AS deliveryPrice,
             DATE_FORMAT(os.lastSheduleDate, '%Y-%m-%d') AS lastSheduleDate,
             o.ordType
      FROM ordersubcriptions os
      JOIN orders o ON o.id = os.orderId
      WHERE os.orderId = ? AND o.userId = ?
        AND (o.ordType = 'Subscription' OR (o.ordType = 'Regular' AND o.sheduleType <> 'One Time'))
      LIMIT 1
      ${forUpdate ? "FOR UPDATE" : ""}
    `,
    [orderId, userId]
  );
  if (!subs.length) throw codedError("NOT_FOUND", "Subscription not found");
  const subscription = subs[0];

  const rawDates = subscription.allSheduleDates;
  const datesText = typeof rawDates === "string" ? rawDates : JSON.stringify(rawDates || []);
  const inSchedule = datesText.includes(`"${sheduleDate}"`);
  if (!inSchedule || sheduleDate > subscription.lastSheduleDate) {
    throw codedError("NOT_FOUND", "Delivery not found");
  }
  if (sheduleDate <= getColomboDateString(new Date(), 0)) {
    throw codedError("NOT_CONFIRMABLE", "Delivery date has passed");
  }

  const [paused] = await queryable.query(
    "SELECT 1 FROM orderpauseddates WHERE orderId = ? AND DATE(pauseDate) = ? LIMIT 1",
    [orderId, sheduleDate]
  );
  if (paused.length) throw codedError("NOT_CONFIRMABLE", "Delivery is paused");

  const [existing] = await queryable.query(
    "SELECT id FROM processorders WHERE orderId = ? AND DATE(sheduleDate) = ? ORDER BY id ASC LIMIT 1",
    [orderId, sheduleDate]
  );

  const [templates] = await queryable.query(
    `
      SELECT p.id, p.paymentMethod, p.deliveryCharge,
             COALESCE(p.creditPaid, 0) AS creditPaid,
             COALESCE(p.moneyPaid, 0)  AS moneyPaid
      FROM processorders p
      WHERE p.id = (SELECT MIN(p2.id) FROM processorders p2 WHERE p2.orderId = ?)
    `,
    [orderId]
  );
  if (!templates.length) throw codedError("NOT_FOUND", "Order not found");

  return {
    subscription,
    isSubscription: subscription.ordType === "Subscription",
    existingProcessOrderId: existing[0]?.id || null,
    template: templates[0],
  };
};

const insertSubscriptionDeliveryProcessOrder = async (
  conn,
  params,
  attempt = 0
) => {
  const { orderId, paymentMethod, packPrice, sheduleDate, confirmed, isSubscription = true, deliveryCharge = 0 } = params;

  await conn.query("CALL `generate_invoice_number`(@new_inv_no)");
  const [[invRow]] = await conn.query("SELECT @new_inv_no AS invNo");
  const invNo = invRow?.invNo;
  if (!invNo) throw new Error("Failed to generate invoice number.");

  if (!isSubscription) {
    try {
      const [result] = await conn.query(
        `
          INSERT INTO processorders (
            orderId, invNo, transactionId, paymentMethod,
            isPaid, amount, creditPaid, moneyPaid, status, reportStatus, qrCode, sheduleDate,
            isConfirmed,
            isCoupon, couponId, couponType, couponValue, total, fullTotal, discount, deliveryCharge
          ) VALUES (?, ?, NULL, ?, 0, 0, 0, 0, ?, NULL, NULL, ?, 0, 0, NULL, NULL, 0, 0, 0, 0, ?)
        `,
        [
          orderId,
          invNo,
          paymentMethod,
          confirmed ? "Ordered" : "Cancelled",
          sheduleDate,
          toNum(deliveryCharge),
        ]
      );
      return { processOrderId: result.insertId, invNo };
    } catch (err) {
      if (attempt < 3 && err.code === "ER_DUP_ENTRY" && String(err.message).includes("invNo")) {
        return insertSubscriptionDeliveryProcessOrder(conn, params, attempt + 1);
      }
      throw err;
    }
  }

  const qrCode = confirmed ? await generateAndUploadInvoiceQRCode(invNo) : null;
  const price = toNum(packPrice);
  const paidByCredit = toNum(params.templateCreditPaid) > 0 && toNum(params.templateMoneyPaid) <= 0;
  const creditPaid = paidByCredit ? price : 0;
  const moneyPaid = paidByCredit ? 0 : price;

  try {
    const [result] = await conn.query(
      `
        INSERT INTO processorders (
          orderId, invNo, transactionId, paymentMethod,
          isPaid, amount, creditPaid, moneyPaid, status, reportStatus, qrCode, sheduleDate,
          isConfirmed,
          isCoupon, couponId, couponType, couponValue, total, fullTotal, discount, deliveryCharge
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, NULL, NULL, 0, ?, ?, 0, 0)
      `,
      [
        orderId,
        invNo,
        paymentMethod,
        1,
        price,
        creditPaid,
        moneyPaid,
        confirmed ? "Ordered" : "Cancelled",
        qrCode,
        sheduleDate,
        confirmed ? 1 : 0,
        price,
        price,
      ]
    );
    return { processOrderId: result.insertId, invNo };
  } catch (err) {
    if (attempt < 3 && err.code === "ER_DUP_ENTRY" && String(err.message).includes("invNo")) {
      return insertSubscriptionDeliveryProcessOrder(conn, params, attempt + 1);
    }
    throw err;
  }
};

const getPopupOrderType = (ordType, sheduleType) => {
  if (ordType === "Subscription") return "Subscription";
  if (sheduleType && String(sheduleType).trim().toLowerCase() !== "one time") return "Recurring";
  return "One Time";
};


const getPendingConfirmationOrderDao = async (
  userId,
  buyerType,
  now = new Date()
) => {
  if (!userId) throw new Error("Invalid userId");

  const nowSeconds = getColomboSecondsOfDay(now);
  const openSeconds = POPUP_OPEN_HOUR * 3600;
  const closeSeconds = POPUP_CLOSE_HOUR * 3600;

  if (
    !POPUP_IGNORE_TIME_WINDOW &&
    (nowSeconds < openSeconds || nowSeconds >= closeSeconds)
  ) {
    return null;
  }

  const today = getColomboDateString(now, 0);

  const sheduleDateAlacarte = getColomboDateString(now, 2);

  const sheduleDatePackage = getColomboDateString(now, 3);

  const openAt = colomboTimeToDate(today, POPUP_IGNORE_TIME_WINDOW ? 0 : POPUP_OPEN_HOUR);
  const closeAt = colomboTimeToDate(today, POPUP_IGNORE_TIME_WINDOW ? 24 : POPUP_CLOSE_HOUR);

  // Recurring / subscription check runs in parallel with the old query (one DB round trip
  // of waiting instead of two). Its failure must never break the old popup.
  const deliveriesPromise = getSubscriptionDeliveriesOnDate(
    userId,
    sheduleDatePackage,
    sheduleDateAlacarte
  ).catch((err) => {
    console.error("[pending-confirmation] subscription check failed:", err.message);
    return [];
  });

  const [rows] = await collectionofficer.promise().query(
    `
      SELECT
        po.id AS processOrderId,
        po.invNo AS invoiceNumber,
        o.createdAt AS readyAt,
        o.ordType,
        o.sheduleType,
        DATE_FORMAT(po.sheduleDate, '%Y-%m-%d') AS sheduleDate
      FROM processorders po
      JOIN orders o ON o.id = po.orderId
      WHERE po.status = ?
        AND COALESCE(po.isConfirmed, 0) = ?
        AND o.userId = ?
        AND (
          (
            o.isPackage = 0
            AND DATE(po.sheduleDate) = ?
          )
          OR
          (
            o.isPackage = 1
            AND o.isFinalizeImdt = 1
            AND DATE(po.sheduleDate) = ?
          )
        )
      ORDER BY po.id ASC
      LIMIT 1
    `,
    [
      POPUP_ORDER_STATUS,
      POPUP_IS_CONFIRMED_VALUE,
      userId,
      sheduleDateAlacarte,
      sheduleDatePackage,
    ]
  );

  const deliveries = await deliveriesPromise;

  if (!rows.length && deliveries.length) {
    // The query already returns only one pending delivery (no extra query per order)
    const d = deliveries[0];
    return {
      visibleSince: new Date(Math.min(openAt.getTime(), now.getTime())),
      msUntilClose: Math.max(closeAt.getTime() - now.getTime(), 0),
      processOrderId: d.processOrderId || null,
      invoiceNumber: d.invoiceNumber || null,
      // no processorders row yet -> the page loads it by orderId + date
      ...(!d.processOrderId && { subscriptionOrderId: d.orderId }),
      sheduleDate: d.sheduleDate,
      ordType: d.ordType,
      orderType: getPopupOrderType(d.ordType, d.sheduleType),
    };
  }

  if (!rows.length) {
    console.log(
      `[pending-confirmation] no order for user ${userId} (buyerType ${buyerType})`
    );
    return null;
  }

  const readyAtMs = new Date(rows[0].readyAt).getTime();
  const visibleSince = new Date(
    Math.min(
      Math.max(openAt.getTime(), Number.isNaN(readyAtMs) ? 0 : readyAtMs),
      now.getTime()
    )
  );

  return {
    processOrderId: rows[0].processOrderId,
    invoiceNumber: rows[0].invoiceNumber,
    sheduleDate: rows[0].sheduleDate,
    ordType: rows[0].ordType,
    orderType: getPopupOrderType(rows[0].ordType, rows[0].sheduleType),
    visibleSince,
    msUntilClose: Math.max(closeAt.getTime() - now.getTime(), 0),
  };
};

const codedError = (code, message) => Object.assign(new Error(message), { code });

const withTransaction = async (work) => {
  const conn = await collectionofficer.promise().getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const lockProcessOrder = async (conn, processOrderId, userId = null) => {
  const params = userId ? [processOrderId, userId] : [processOrderId];
  const [rows] = await conn.query(
    `SELECT po.id,
            po.paymentMethod,
            COALESCE(po.isConfirmed, 0) AS isConfirmed,
            COALESCE(po.isPaid, 0)      AS isPaid,
            COALESCE(po.amount, 0)      AS amount,
            COALESCE(po.creditPaid, 0)  AS creditPaid,
            COALESCE(po.moneyPaid, 0)   AS moneyPaid,
            po.isCoupon, po.couponType, po.couponValue, po.deliveryCharge,
            po.invNo, po.qrCode, po.status,
            DATE_FORMAT(po.sheduleDate, '%Y-%m-%d') AS sheduleDate,
            o.id AS orderId,
            o.delivaryMethod,
            o.userId,
            o.ordType
     FROM processorders po
     INNER JOIN orders o ON o.id = po.orderId
     WHERE po.id = ? ${userId ? "AND o.userId = ?" : ""}
     FOR UPDATE`,
    params
  );
  if (!rows.length) throw codedError("NOT_FOUND", "Order not found");
  return rows[0];
};

const adjustUserCredit = async (conn, userId, delta) => {
  if (delta > 0.001) {
    const [upd] = await conn.query(
      `UPDATE marketplaceusers
       SET creditBalance = creditBalance - ?
       WHERE id = ? AND creditBalance >= ?`,
      [delta, userId, delta]
    );
    if (upd.affectedRows === 0) throw codedError("INSUFFICIENT_CREDIT", "Insufficient credit");
  } else if (delta < -0.001) {
    await conn.query(`UPDATE marketplaceusers SET creditBalance = creditBalance + ? WHERE id = ?`, [-delta, userId]);
  }
};

const saveConfirmation = async (conn, {
  processOrderId,
  paymentMethod,
  isPaid,
  amount,
  creditPaid,
  moneyPaid,
  transactionId,
}) => {
  const [[qrRow]] = await conn.query(
    `SELECT invNo, qrCode FROM processorders WHERE id = ?`,
    [processOrderId]
  );
  let qrCode = qrRow?.qrCode || null;
  if (!qrCode && qrRow?.invNo) {
    qrCode = await generateAndUploadInvoiceQRCode(qrRow.invNo);
  }

  const [result] = await conn.query(
    `UPDATE processorders
     SET isConfirmed = 1,
         qrCode = COALESCE(qrCode, ?),
         paymentMethod = ?,
         isPaid = ?,
         amount = ?,
         creditPaid = ?,
         moneyPaid = ?,
         transactionId = COALESCE(?, transactionId)
     WHERE id = ?`,
    [
      qrCode,
      paymentMethod,
      isPaid ? 1 : 0,
      amount,
      creditPaid,
      moneyPaid,
      transactionId || null,
      processOrderId,
    ]
  );
  console.log("[Order Confirmation DB] processorders update:", {
    processOrderId,
    qrGenerated: !qrRow?.qrCode && !!qrCode,
    affectedRows: result.affectedRows,
    changedRows: result.changedRows,
  });
  return [result];
};

const saveUpdatedOrderPrices = async (conn, processOrderId, row) => {
  const orderId = row.orderId;
  const qtyInKg = `(CASE WHEN LOWER(oai.unit) = 'g' THEN oai.qty / 1000 ELSE oai.qty END)`;

  await conn.query(
    `UPDATE orderadditionalitems oai
     JOIN marketplaceitems m ON m.id = oai.productId
     SET oai.normalPrice = ROUND(m.normalPrice * ${qtyInKg}, 2),
         oai.discount    = ROUND(m.discount * ${qtyInKg}, 2),
         oai.price       = ROUND((m.normalPrice - m.discount) * ${qtyInKg}, 2)
     WHERE oai.proOrderId = ?
        OR (oai.proOrderId IS NULL AND oai.orderId = ?)`,
    [processOrderId, orderId]
  );

  const [sumRows] = await conn.query(
    `SELECT COALESCE(SUM(normalPrice), 0) AS normalTotal,
            COALESCE(SUM(price), 0)       AS priceTotal,
            COALESCE(SUM(discount), 0)    AS discountTotal
     FROM orderadditionalitems
     WHERE proOrderId = ?
        OR (proOrderId IS NULL AND orderId = ?)`,
    [processOrderId, orderId]
  );

  const [pkgRows] = await conn.query(
    `SELECT COALESCE(SUM(mp.packageFee * op.qty), 0) AS packagesTotal
   FROM orderpackage op
   JOIN marketplacepackages mp ON mp.id = op.packageId
   WHERE op.orderId = ?`,
    [processOrderId]
  );

  const packagesTotal = toNum(pkgRows[0].packagesTotal);

  const isPickup = String(row.delivaryMethod || "").toLowerCase() === "pickup";
  const isFreeDelivery = !!row.isCoupon && /free\s*deliv/i.test(row.couponType || "");
  const baseDeliveryFee = isPickup || isFreeDelivery ? 0 : round2(toNum(row.deliveryCharge));
  const waiveDelivery =
    baseDeliveryFee > 0 &&
    row.ordType !== "Subscription" &&
    !!(await findSameDayConfirmedOrder(conn, processOrderId));
  const deliveryFee = waiveDelivery ? 0 : baseDeliveryFee;
  const couponDiscount = row.isCoupon && !isFreeDelivery ? round2(toNum(row.couponValue)) : 0;

  // Dash retail orders carry a service fee that must stay in the stored total
  const [feeRows] = await conn.query(
    `SELECT o.orderApp, mu.buyerType
     FROM orders o
     LEFT JOIN marketplaceusers mu ON mu.id = o.userId
     WHERE o.id = ?`,
    [orderId]
  );
  const isDashOrder = String(feeRows[0]?.orderApp || "").trim().toLowerCase() === "dash";
  const isWholesale = String(feeRows[0]?.buyerType || "").trim().toLowerCase() === "wholesale";
  const serviceFee = isDashOrder && !isWholesale ? DASH_RETAIL_SERVICE_FEE : 0;

  const total = Math.max(
    round2(packagesTotal + toNum(sumRows[0].normalTotal) + deliveryFee + serviceFee - couponDiscount),
    0
  );
  const discount = round2(toNum(sumRows[0].discountTotal));
  const fullTotal = Math.max(round2(total - discount), 0);

  await conn.query(
    `UPDATE processorders SET total = ?, fullTotal = ?, discount = ?${waiveDelivery ? ", deliveryCharge = 0" : ""} WHERE id = ?`,
    [total, fullTotal, discount, processOrderId]
  );

  return { total, fullTotal, discount };
};

const reduceRecurringRemainCount = async (conn, row) => {
  if (row.ordType !== "Regular") return;
  await conn.query(
    `UPDATE ordersubcriptions os
     JOIN orders o ON o.id = os.orderId
     SET os.remainOrdCount = GREATEST(COALESCE(os.remainOrdCount, 0) - 1, 0)
     WHERE os.orderId = ?
       AND o.ordType = 'Regular'
       AND o.sheduleType <> 'One Time'`,
    [row.orderId]
  );
};

const confirmWithoutGatewayDao = async ({ processOrderId, userId, summary }) => {
  const { paymentType } = summary;
  const isCardOrder = paymentType === "CARD" || paymentType === "CARD_CREDIT";
  const isFullyCredit = paymentType === "FULLY_CREDIT";

  return withTransaction(async (conn) => {
    const row = await lockProcessOrder(conn, processOrderId, userId);
    if (Number(row.isConfirmed) === 1) throw codedError("ALREADY_CONFIRMED", "Already confirmed");
    if (row.ordType === "Subscription") throw codedError("NOT_CONFIRMABLE", "Subscription delivery");

    const creditApplied = round2(Math.min(toNum(summary.creditApplied), toNum(summary.total)));

    await saveUpdatedOrderPrices(conn, processOrderId, row);

    await adjustUserCredit(conn, row.userId, round2(creditApplied - toNum(row.creditPaid)));

    const wasFullyCredit =
      toNum(row.creditPaid) > 0 && toNum(row.moneyPaid) <= 0 && Number(row.isPaid) === 1;
    const priceDecreased = isFullyCredit && wasFullyCredit && creditApplied + 0.001 < toNum(row.creditPaid);

    await saveConfirmation(conn, {
      processOrderId,
      paymentMethod: isCardOrder ? "Card" : row.paymentMethod,
      isPaid: isFullyCredit || isCardOrder || Number(row.isPaid) === 1,
      amount: priceDecreased ? creditApplied : toNum(row.amount),
      creditPaid: creditApplied,
      moneyPaid: toNum(row.moneyPaid),
      transactionId: null,
    });

    await reduceRecurringRemainCount(conn, row);

    return { confirmed: true };
  });
};

const confirmAfterCardPaymentDao = async ({ processOrderId, creditApplied = 0, amountPaid, total, transactionId }) => {
  return withTransaction(async (conn) => {
    const row = await lockProcessOrder(conn, processOrderId);
    if (Number(row.isConfirmed) === 1) return { confirmed: true, alreadyConfirmed: true };

    const credit = round2(Math.min(toNum(creditApplied), toNum(total)));

    const priorCard = String(row.paymentMethod || "").toLowerCase() === "card" && Number(row.isPaid) === 1
      ? toNum(row.moneyPaid)
      : 0;

    const required = Math.max(round2(total - credit - priorCard), 0);
    const hasAmount = amountPaid !== null && amountPaid !== undefined && !Number.isNaN(Number(amountPaid));
    if (!hasAmount) {
      throw codedError("AMOUNT_MISMATCH", "Verified payment amount is missing");
    }
    const paid = round2(Number(amountPaid));
    if (Math.abs(paid - required) > 0.01) {
      throw codedError("AMOUNT_MISMATCH", `Paid ${paid} but ${required} required`);
    }

    await saveUpdatedOrderPrices(conn, processOrderId, row);

    await adjustUserCredit(conn, row.userId, round2(credit - toNum(row.creditPaid)));

    const moneyPaidTotal = round2(priorCard + paid);

    await saveConfirmation(conn, {
      processOrderId,
      paymentMethod: "Card",
      isPaid: true,
      amount: round2(credit + moneyPaidTotal),
      creditPaid: credit,
      moneyPaid: moneyPaidTotal,
      transactionId,
    });

    await reduceRecurringRemainCount(conn, row);

    return { confirmed: true };
  });
};

const confirmSubscriptionDeliveryDao = async ({ processOrderId, userId }) => {
  return withTransaction(async (conn) => {
    const row = await lockProcessOrder(conn, processOrderId, userId);
    if (row.ordType !== "Subscription") throw codedError("NOT_CONFIRMABLE", "Not a subscription order");
    if (Number(row.isConfirmed) === 1) throw codedError("ALREADY_CONFIRMED", "Already confirmed");
    if (String(row.status || "").toLowerCase() !== "ordered") {
      throw codedError("NOT_CONFIRMABLE", "Order can no longer be confirmed");
    }

    const [subs] = await conn.query(
      `SELECT id, packPrice, allSheduleDates
       FROM ordersubcriptions
       WHERE orderId = ?
       LIMIT 1
       FOR UPDATE`,
      [row.orderId]
    );
    if (!subs.length) throw codedError("NOT_FOUND", "Subscription not found");
    const subscription = subs[0];

    const qrCodeUrl = row.qrCode || (await generateAndUploadInvoiceQRCode(row.invNo));

    await conn.query(
      `UPDATE processorders SET isConfirmed = 1, qrCode = ? WHERE id = ?`,
      [qrCodeUrl, processOrderId]
    );

    await conn.query(
      `UPDATE ordersubcriptions
       SET remainOrdCount = GREATEST(COALESCE(remainOrdCount, 0) - 1, 0),
           usedallocated  = GREATEST(COALESCE(usedallocated, 0) - COALESCE(allPackPrice, 0), 0)
       WHERE id = ?`,
      [subscription.id]
    );

    console.log("[Order Confirmation] Subscription delivery confirmed:", {
      processOrderId,
      orderId: row.orderId,
    });

    return { confirmed: true };
  });
};

const getSubscriptionDeliveryConfirmationDao = async ({ orderId, sheduleDate, userId, buyerType }) => {
  const db = collectionofficer.promise();
  const { existingProcessOrderId, template, isSubscription } = await loadSubscriptionDelivery(db, {
    orderId,
    sheduleDate,
    userId,
  });

  if (existingProcessOrderId) {
    const data = await getOrderConfirmationDao(existingProcessOrderId, userId, buyerType);
    return data && { ...data, processOrderId: existingProcessOrderId };
  }

  const data = await getOrderConfirmationDao(template.id, userId, buyerType, {
    asNewDelivery: !isSubscription,
    scheduleDate: sheduleDate,
  });
  if (!data) return null;

  const scheduleLabel = formatScheduleLabel(sheduleDate);
  return {
    ...data,
    processOrderId: null,
    subscriptionDelivery: { orderId: Number(orderId), sheduleDate },
    isConfirmed: false,
    invoiceNumber: null,
    statusLabel: POPUP_ORDER_STATUS,
    schedule: { ...data.schedule, date: scheduleLabel },
    details: {
      ...data.details,
      invoiceNumber: null,
      statusLabel: POPUP_ORDER_STATUS,
      scheduledDate: scheduleLabel,
    },
  };
};

const saveSubscriptionDeliveryDao = async ({ orderId, sheduleDate, userId, confirmed }) => {
  return withTransaction(async (conn) => {
    const { subscription, existingProcessOrderId, template, isSubscription } = await loadSubscriptionDelivery(conn, {
      orderId,
      sheduleDate,
      userId,
      forUpdate: true,
    });

    if (existingProcessOrderId) {
      throw codedError(confirmed ? "ALREADY_CONFIRMED" : "ALREADY_CANCELLED", "Delivery already handled");
    }

    const { processOrderId, invNo } = await insertSubscriptionDeliveryProcessOrder(conn, {
      orderId,
      paymentMethod: template.paymentMethod,
      packPrice: subscription.deliveryPrice, // main + add-ons for one delivery
      sheduleDate,
      confirmed,
      isSubscription,
      deliveryCharge: template.deliveryCharge,
      templateCreditPaid: template.creditPaid,
      templateMoneyPaid: template.moneyPaid,
    });

    await conn.query(
      `INSERT INTO orderpackage (orderId, packageId, qty)
       SELECT ?, op.packageId, op.qty FROM orderpackage op WHERE op.orderId = ?`,
      [processOrderId, template.id]
    );

    if (!isSubscription) {
      await conn.query(
        `INSERT INTO orderadditionalitems (orderId, proOrderId, productId, packId, qty, unit, normalPrice, price, discount, isPacked)
         SELECT oai.orderId, ?, oai.productId, oai.packId, oai.qty, oai.unit, oai.normalPrice, oai.price, oai.discount, 0
         FROM orderadditionalitems oai
         WHERE oai.proOrderId = ?`,
        [processOrderId, template.id]
      );

      // total / fullTotal / discount of the new row from its packages + items + delivery charge,
      // no coupon. Same calculation for confirm and cancel, so a cancelled delivery keeps
      // the same totals a confirmed one would get.
      const [[orderRow]] = await conn.query(
        `SELECT delivaryMethod FROM orders WHERE id = ?`,
        [orderId]
      );
      await saveUpdatedOrderPrices(conn, processOrderId, {
        orderId,
        delivaryMethod: orderRow?.delivaryMethod,
        isCoupon: 0,
        couponType: null,
        couponValue: 0,
        deliveryCharge: template.deliveryCharge,
      });

      if (!confirmed) {
        await conn.query(
          `UPDATE ordersubcriptions
           SET remainOrdCount = GREATEST(COALESCE(remainOrdCount, 0) - 1, 0)
           WHERE id = ?`,
          [subscription.id]
        );
      }

      console.log("[Order Confirmation] Regular recurring delivery created:", {
        orderId,
        sheduleDate,
        processOrderId,
        invNo,
        confirmed,
      });

      const isCard = String(template.paymentMethod || "").toLowerCase() === "card";
      // confirm: the caller runs the normal confirmation (payment) flow on processOrderId next
      return confirmed
        ? { ordType: "Regular", requiresConfirmation: true, processOrderId, invoiceNumber: invNo }
        : { status: "Cancelled", processOrderId, invoiceNumber: invNo, creditRefunded: 0, cancelType: isCard ? "CARD" : "CASH" };
    }

    await conn.query(
      confirmed
        ? `UPDATE ordersubcriptions
           SET remainOrdCount = GREATEST(COALESCE(remainOrdCount, 0) - 1, 0),
               usedallocated  = GREATEST(COALESCE(usedallocated, 0) - COALESCE(allPackPrice, 0), 0)
           WHERE id = ?`
        : `UPDATE ordersubcriptions
           SET remainOrdCount = GREATEST(COALESCE(remainOrdCount, 0) - 1, 0)
           WHERE id = ?`,
      [subscription.id]
    );

    if (!confirmed) {
      await insertCancelTransaction(conn, processOrderId, subscription.deliveryPrice);
    }

    console.log("[Order Confirmation] Subscription delivery saved:", {
      orderId,
      sheduleDate,
      processOrderId,
      invNo,
      confirmed,
    });

    return confirmed
      ? { confirmed: true, processOrderId, invoiceNumber: invNo }
      : { status: "Cancelled", processOrderId, invoiceNumber: invNo, creditRefunded: 0, cancelType: "PREPAID" };
  });
};

const handleConfirmationPaymentSuccess = async ({ reference, transactionId, amountPaid }) => {
  const match = /^CNF_(\d+)_(\d+(?:\.\d+)?)_\d+$/.exec(reference || "");
  if (!match) return null;

  const processOrderId = Number(match[1]);
  const creditApplied = parseFloat(match[2]);

  const [rows] = await collectionofficer.promise().query(
    `SELECT o.userId, mu.buyerType
     FROM processorders po
     INNER JOIN orders o ON o.id = po.orderId
     LEFT JOIN marketplaceusers mu ON mu.id = o.userId
     WHERE po.id = ?`,
    [processOrderId]
  );
  if (!rows.length) throw codedError("NOT_FOUND", "Order not found");

  const data = await getOrderConfirmationDao(processOrderId, rows[0].userId, rows[0].buyerType);
  if (!data) throw codedError("NOT_FOUND", "Order not found");

  return confirmAfterCardPaymentDao({
    processOrderId,
    creditApplied,
    amountPaid: amountPaid === null || amountPaid === undefined ? null : parseFloat(amountPaid),
    total: data.summary.total,
    transactionId,
  });
};

const getConfirmationStatusDao = async (processOrderId, userId) => {
  const [rows] = await collectionofficer.promise().query(
    `SELECT COALESCE(po.isConfirmed, 0) AS isConfirmed, po.invNo
     FROM processorders po
     INNER JOIN orders o ON o.id = po.orderId
     WHERE po.id = ? AND o.userId = ?
     LIMIT 1`,
    [processOrderId, userId]
  );
  return rows.length ? { isConfirmed: Number(rows[0].isConfirmed) === 1, invoiceNumber: rows[0].invNo } : null;
};

const CUSTOMER_CANCEL_NOTE = "The customer voluntarily cancelled the order.";

const insertCancelTransaction = (conn, processOrderId, amount) =>
  conn.query(
    `INSERT INTO returncanceltransaction (orderId, amount, note) VALUES (?, ?, ?)`,
    [processOrderId, round2(toNum(amount)), CUSTOMER_CANCEL_NOTE]
  );

const cancelOrderConfirmationDao = async ({ processOrderId, userId }) => {
  const conn = await collectionofficer.promise().getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT po.id, po.status, po.paymentMethod, po.creditPaid,
              COALESCE(po.moneyPaid, 0) AS moneyPaid,
              COALESCE(po.amount, 0) AS amount,
              COALESCE(po.isConfirmed, 0) AS isConfirmed,
              COALESCE(po.isPaid, 0) AS isPaid,
              o.id AS orderId, o.ordType, o.sheduleType
       FROM processorders po
       INNER JOIN orders o ON o.id = po.orderId
       WHERE po.id = ? AND o.userId = ?
       FOR UPDATE`,
      [processOrderId, userId]
    );

    if (!rows.length) {
      throw Object.assign(new Error("Order not found"), { code: "NOT_FOUND" });
    }

    const po = rows[0];
    const status = (po.status || "").toLowerCase();

    if (status === "cancelled") {
      throw Object.assign(new Error("Already cancelled"), { code: "ALREADY_CANCELLED" });
    }
    if (Number(po.isConfirmed) === 1) {
      throw Object.assign(new Error("Already confirmed"), { code: "ALREADY_CONFIRMED" });
    }
    if (status !== "ordered") {
      throw Object.assign(new Error("Not cancellable"), { code: "NOT_CANCELLABLE" });
    }

    if (po.ordType === "Subscription") {
      await conn.query(`UPDATE processorders SET status = 'Cancelled' WHERE id = ?`, [processOrderId]);
      if (Number(po.isPaid) === 1) {
        await insertCancelTransaction(conn, processOrderId, po.amount);
      }

      await conn.query(
        `UPDATE ordersubcriptions
         SET remainOrdCount = GREATEST(COALESCE(remainOrdCount, 0) - 1, 0)
         WHERE orderId = ?`,
        [po.orderId]
      );

      await conn.commit();

      return { status: "Cancelled", creditRefunded: 0, cancelType: "PREPAID" };
    }

    const isCard = (po.paymentMethod || "").toLowerCase() === "card";
    const creditRefund = Number(po.isPaid) === 1
      ? round2(toNum(po.amount))
      : round2(toNum(po.creditPaid));

    if (creditRefund > 0) {
      await conn.query(
        `UPDATE marketplaceusers
         SET creditBalance = creditBalance + ?
         WHERE id = ?`,
        [creditRefund, userId]
      );
    }

    await conn.query(`UPDATE processorders SET status = 'Cancelled' WHERE id = ?`, [processOrderId]);

    await reduceRecurringRemainCount(conn, po);

    if (Number(po.isPaid) === 1) {
      await insertCancelTransaction(conn, processOrderId, creditRefund);
    }

    await conn.commit();

    return {
      status: "Cancelled",
      creditRefunded: creditRefund,
      cancelType:
        creditRefund > 0
          ? isCard ? "CARD_CREDIT" : "CASH_CREDIT"
          : isCard ? "CARD" : "CASH",
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const PAUSE_MIN_GAP_DAYS = 4;
const PAUSE_MAX_ORDERS = 4;

const toColomboYMD = (d) =>
  d instanceof Date
    ? d.toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" })
    : String(d).trim().slice(0, 10);

// Scheduled dates at least `minGap` days away and within the subscription
const getUpcomingDates = (raw, lastDate, minGap = PAUSE_MIN_GAP_DAYS) => {
  let dates = raw || [];
  if (typeof raw === "string") {
    try {
      dates = JSON.parse(raw);
    } catch {
      dates = raw.split(",");
    }
  }
  if (!Array.isArray(dates)) dates = [];

  const cutoff = getColomboDateString(new Date(), minGap);
  const last = lastDate ? toColomboYMD(lastDate) : null;

  return [...new Set(dates.map(toColomboYMD))]
    .filter((d) => SUBSCRIPTION_DATE_RE.test(d) && d >= cutoff && (!last || d <= last))
    .sort();
};

const getPauseSummaryDao = async (orderId) => {
  const db = collectionofficer.promise();

  const [[sub]] = await db.query(
    "SELECT allSheduleDates, lastSheduleDate FROM ordersubcriptions WHERE orderId = ? LIMIT 1",
    [orderId]
  );
  if (!sub) return { nextOrderDate: null, pausedUntilEnd: false };

  const [paused] = await db.query(
    "SELECT DATE_FORMAT(pauseDate, '%Y-%m-%d') AS d FROM orderpauseddates WHERE orderId = ?",
    [orderId]
  );
  const pausedSet = new Set(paused.map((p) => p.d));

  // mysql2 returns JSON columns already parsed; the string check is a fallback
  const allDates =
    typeof sub.allSheduleDates === "string"
      ? JSON.parse(sub.allSheduleDates)
      : sub.allSheduleDates || [];
  const finalDate = allDates.map(toColomboYMD).sort().pop();
  const pausedUntilEnd = !!finalDate && pausedSet.has(finalDate);

  const nextOrderDate = pausedUntilEnd
    ? null
    : getUpcomingDates(sub.allSheduleDates, sub.lastSheduleDate, 3)
      .find((d) => !pausedSet.has(d)) || null;

  return { nextOrderDate, pausedUntilEnd };
};

const getPausableDatesDao = async (userId, subscriptionId) => {
  const [rows] = await collectionofficer.promise().query(
    `SELECT os.id AS subscriptionId, os.orderId, os.allSheduleDates, os.lastSheduleDate
       FROM ordersubcriptions os
       JOIN orders o ON o.id = os.orderId
      WHERE os.id = ? AND o.userId = ?
      LIMIT 1`,
    [subscriptionId, userId]
  );
  // thrown as a string because the existing controller checks for this exact value
  if (!rows.length) throw "Recurring order not found";

  const sub = rows[0];
  const upcoming = getUpcomingDates(sub.allSheduleDates, sub.lastSheduleDate);

  return {
    subscriptionId: sub.subscriptionId,
    orderId: sub.orderId,
    validUntil: sub.lastSheduleDate ? toColomboYMD(sub.lastSheduleDate) : null,
    pausableDates: upcoming.slice(0, PAUSE_MAX_ORDERS),
    nextOrderDate: upcoming[PAUSE_MAX_ORDERS] || null,
  };
};

const pauseSubscriptionDao = ({ orderId, userId, pauseDates }) =>
  withTransaction(async (conn) => {
    // Lock the row so two requests can't pause the same subscription
    const [rows] = await conn.query(
      `SELECT os.id, os.allSheduleDates, os.lastSheduleDate, os.grpStatus
         FROM ordersubcriptions os
         JOIN orders o ON o.id = os.orderId
        WHERE os.orderId = ? AND o.userId = ? AND o.ordType = 'Subscription'
        LIMIT 1
        FOR UPDATE`,
      [orderId, userId]
    );
    if (!rows.length) throw codedError("NOT_FOUND", "Subscription not found");

    const sub = rows[0];
    if ((sub.grpStatus || "Active") !== "Active") {
      throw codedError("NOT_PAUSABLE", "This subscription can't be paused");
    }

    // Requested dates must be the first N available dates, as selected in the UI
    const allowed = getUpcomingDates(sub.allSheduleDates, sub.lastSheduleDate)
      .slice(0, PAUSE_MAX_ORDERS);
    const requested = [...new Set(pauseDates)].sort();
    if (requested.some((d, i) => d !== allowed[i])) {
      throw codedError("INVALID_DATES", "Selected dates are no longer available");
    }

    const [result] = await conn.query(
      "INSERT INTO orderpauseddates (orderId, pauseDate) VALUES ?",
      [requested.map((d) => [orderId, d])]
    );

    await conn.query(
      "UPDATE ordersubcriptions SET grpStatus = 'Paused' WHERE id = ?",
      [sub.id]
    );

    return { savedCount: result.affectedRows };
  });

const hasPausedDates = (orderId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT COUNT(*) AS total
      FROM orderpauseddates
      WHERE orderId = ?
    `;

    collectionofficer.query(sql, [orderId], (err, results) => {
      if (err) return reject(err);
      resolve(results[0].total > 0);
    });
  });
};

const SUBSCRIPTION_CANCEL_NOTE = "The total amount for the returned, paused and cancelled orders.";

const cancelSubscriptionByOrderId = ({ orderId, userId, cancelFee }) =>
  withTransaction(async (conn) => {
    const [[sub]] = await conn.query(
      `SELECT os.id, os.grpStatus, COALESCE(os.usedallocated, 0) AS usedallocated
         FROM ordersubcriptions os
         JOIN orders o ON o.id = os.orderId
        WHERE os.orderId = ? AND o.userId = ?
        LIMIT 1
        FOR UPDATE`,
      [orderId, userId]
    );

    if (!sub) throw codedError("NOT_FOUND", "Subscription not found");
    if (!["Active", "Paused"].includes(sub.grpStatus || "Active")) {
      throw codedError("NOT_CANCELLABLE", `Subscription is already ${sub.grpStatus}`);
    }

    const fee = round2(toNum(cancelFee));
    const transactionAmount = toNum(sub.usedallocated) - fee;

    const [result] = await conn.query(
      `UPDATE ordersubcriptions
          SET grpStatus = 'Cancelled',
              cancelFee = ?,
              usedallocated = 0
        WHERE id = ?`,
      [fee, sub.id]
    );

    await conn.query(
      `INSERT INTO subcriptiontransaction (mainOrderId, note, amount) VALUES (?, ?, ?)`,
      [orderId, SUBSCRIPTION_CANCEL_NOTE, transactionAmount]
    );

    await conn.query(
      `UPDATE marketplaceusers m
       SET m.creditBalance = m.creditBalance + ?
       WHERE m.id = ?`,
      [transactionAmount, userId]
    );

    return result;
  });

// Export the DAO
module.exports = {
  getRetailOrderByIdDao,
  getRetailOrderHistoryDao,
  getRecurringOrderDetailsDao,
  getRecurringScheduledPreviousOrdersDao,
  getSubscriptionPackagesDao,
  getRetailOrderInvoiceByOrderIdDao,
  getOrderPackageDetailsDao, // Include the existing function
  getOrderAdditionalItemsDao,
  getLastAddress,
  getLatestOrderAddress,
  getSavedAddressesByCustomerId,
  getOrderConfirmationDao,
  getPendingConfirmationOrderDao,
  confirmWithoutGatewayDao,
  confirmAfterCardPaymentDao,
  confirmSubscriptionDeliveryDao,
  getSubscriptionDeliveryConfirmationDao,
  saveSubscriptionDeliveryDao,
  handleConfirmationPaymentSuccess,
  getConfirmationStatusDao,
  cancelOrderConfirmationDao,
  saveUpdatedOrderPrices,
  getOrderComplaintDao,
  getComplaintImagesDao,
  getAvailablePromosDao,
  getUserUsedCouponIdsDao,
  getPausableDatesDao,
  pauseSubscriptionDao,
  hasPausedDates,
  cancelSubscriptionByOrderId,
  pauseSubscriptionDao,
  getPauseSummaryDao
};
