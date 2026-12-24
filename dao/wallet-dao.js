const { collectionofficer: marketPlace } = require("../startup/database");

const getConn = () =>
  new Promise((res, rej) => marketPlace.getConnection((e, c) => (e ? rej(e) : res(c))));
const q = (conn, sql, params = []) =>
  new Promise((res, rej) => conn.query(sql, params, (e, rows) => (e ? rej(e) : res(rows))));
const begin = (c) => new Promise((res, rej) => c.beginTransaction((e) => (e ? rej(e) : res())));
const commit = (c) => new Promise((res, rej) => c.commit((e) => (e ? rej(e) : res())));
const rollback = (c) => new Promise((res) => c.rollback(() => res()));

const withConn = async (fn) => {
  const conn = await getConn();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
};

const withTx = (fn) =>
  withConn(async (conn) => {
    try {
      await begin(conn);
      const out = await fn(conn);
      await commit(conn);
      return out;
    } catch (err) {
      await rollback(conn);
      throw err;
    }
  });

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const codedError = (code, message) => Object.assign(new Error(message), { code });

exports.getBalance = (userId) =>
  withConn(async (c) => {
    const [row] = await q(c, "SELECT creditBalance FROM marketplaceusers WHERE id = ?", [userId]);
    return row ? Number(row.creditBalance) || 0 : 0;
  });

exports.getTransactions = (userId, limit = 20) =>
  withConn((c) =>
    q(
      c,
      `SELECT id, reference, type, status, amount, balanceBefore, balanceAfter, createdAt
         FROM wallettransaction WHERE userId = ? ORDER BY id DESC LIMIT ?`,
      [userId, limit]
    )
  );

exports.getSubscriptionAllocations = (userId) =>
  withConn(async (c) => {
    const rows = await q(
      c,
      `SELECT os.id AS subscriptionId,
              os.orderId,
              COALESCE(os.grpStatus, 'Active') AS status,
              COALESCE(os.usedallocated, 0) AS remainingAmount,
              DATE_FORMAT(os.lastSheduleDate, '%Y-%m-%d') AS endsOn,
              (SELECT DATE_FORMAT(MAX(pod.pauseDate), '%Y-%m-%d')
                 FROM orderpauseddates pod WHERE pod.orderId = os.orderId) AS pausedUntil,
              (SELECT GROUP_CONCAT(DISTINCT mp.displayName ORDER BY mp.displayName SEPARATOR ', ')
                 FROM processorders po
                 INNER JOIN orderpackage op ON op.orderId = po.id
                 INNER JOIN marketplacepackages mp ON mp.id = op.packageId
                WHERE po.orderId = o.id) AS packageName,
              o.createdAt
         FROM ordersubcriptions os
         INNER JOIN orders o ON o.id = os.orderId
        WHERE o.userId = ?
          AND COALESCE(os.grpStatus, 'Active') IN ('Active', 'Paused')
        ORDER BY o.createdAt DESC, os.id DESC`,
      [userId]
    );

    const subscriptions = rows.map((r) => ({
      subscriptionId: r.subscriptionId,
      orderId: r.orderId,
      packageName: r.packageName || "Subscription Package",
      status: r.status,
      remainingAmount: round2(r.remainingAmount),
      endsOn: r.endsOn,
      pausedUntil: r.status === "Paused" ? r.pausedUntil : null,
      createdAt: r.createdAt,
    }));

    return {
      totalAllocated: round2(subscriptions.reduce((sum, s) => sum + s.remainingAmount, 0)),
      count: subscriptions.length,
      subscriptions,
    };
  });

// One payment may have 2 rows: return them as one (total amount, final balance)
exports.getByReference = (reference) =>
  withConn(async (c) => {
    const rows = await q(c, "SELECT * FROM wallettransaction WHERE reference = ? ORDER BY id", [reference]);
    if (!rows.length) return null;
    return {
      ...rows[0],
      amount: round2(rows.reduce((sum, r) => sum + Number(r.amount), 0)),
      balanceAfter: rows[rows.length - 1].balanceAfter,
    };
  });

exports.createPending = ({ userId, reference, checkoutId, type, amount }) =>
  withConn((c) =>
    q(
      c,
      `INSERT INTO wallettransaction (userId, reference, checkoutId, type, status, amount)
       VALUES (?, ?, ?, ?, 'PENDING', ?)`,
      [userId, reference, checkoutId || null, type, amount]
    )
  );

exports.setCheckoutId = (reference, checkoutId) =>
  withConn((c) =>
    q(c, "UPDATE wallettransaction SET checkoutId = ? WHERE reference = ?", [checkoutId, reference])
  );

exports.markStatus = (reference, status) =>
  withConn((c) =>
    q(c, "UPDATE wallettransaction SET status = ? WHERE reference = ? AND status = 'PENDING'", [status, reference])
  );

/**
 * Idempotent (webhook + status fallback). The split is decided HERE, using the
 * locked balance: first pay off what is owed, the rest is a recharge.
 */
exports.settleClear = ({ reference, userId, paymentId, paidAmount }) =>
  withTx(async (conn) => {
    const rows = await q(
      conn,
      "SELECT * FROM wallettransaction WHERE reference = ? ORDER BY id FOR UPDATE",
      [reference]
    );
    const tx = rows[0];
    if (!tx) throw codedError("NOT_FOUND", `No wallet transaction for ${reference}`);
    if (String(tx.userId) !== String(userId)) throw codedError("USER_MISMATCH", "Wallet payment user mismatch");

    if (tx.status === "SUCCEEDED") {
      return { newBalance: Number(rows[rows.length - 1].balanceAfter), alreadySettled: true };
    }
    if (Math.abs(Number(tx.amount) - Number(paidAmount)) > 0.01) {
      throw codedError("AMOUNT_MISMATCH", `Expected ${tx.amount}, gateway reported ${paidAmount}`);
    }

    const [user] = await q(conn, "SELECT creditBalance FROM marketplaceusers WHERE id = ? FOR UPDATE", [userId]);
    if (!user) throw codedError("NOT_FOUND", "User not found");

    const before = Number(user.creditBalance) || 0;
    const paid = Number(tx.amount);
    const clear = round2(Math.min(paid, Math.max(0, -before)));
    const recharge = round2(paid - clear);

    const parts = [];
    if (clear > 0) parts.push({ type: "CLEAR_NEGATIVE", amount: clear });
    if (recharge > 0) parts.push({ type: "RECHARGE_BALANCE", amount: recharge });

    let balance = before;
    for (const [i, part] of parts.entries()) {
      const after = round2(balance + part.amount);
      if (i === 0) {
        await q(
          conn,
          `UPDATE wallettransaction SET type = ?, amount = ?, status = 'SUCCEEDED',
                  transactionId = ?, balanceBefore = ?, balanceAfter = ? WHERE id = ?`,
          [part.type, part.amount, paymentId || null, balance, after, tx.id]
        );
      } else {
        await q(
          conn,
          `INSERT INTO wallettransaction
             (userId, reference, checkoutId, type, status, transactionId, amount, balanceBefore, balanceAfter)
           VALUES (?, ?, ?, ?, 'SUCCEEDED', ?, ?, ?, ?)`,
          [userId, reference, tx.checkoutId, part.type, paymentId || null, part.amount, balance, after]
        );
      }
      balance = after;
    }

    await q(conn, "UPDATE marketplaceusers SET creditBalance = ? WHERE id = ?", [balance, userId]);
    return { newBalance: balance, alreadySettled: false };
  });