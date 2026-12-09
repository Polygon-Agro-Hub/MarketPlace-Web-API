// marketplaceusers is read/written through the collectionofficer pool (see user-dao.js)
const { collectionofficer: marketPlace } = require("../startup/database");

const getConn = () =>
  new Promise((res, rej) => marketPlace.getConnection((e, c) => (e ? rej(e) : res(c))));
const q = (conn, sql, params = []) =>
  new Promise((res, rej) => conn.query(sql, params, (e, rows) => (e ? rej(e) : res(rows))));
const begin = (c) => new Promise((res, rej) => c.beginTransaction((e) => (e ? rej(e) : res())));
const commit = (c) => new Promise((res, rej) => c.commit((e) => (e ? rej(e) : res())));
const rollback = (c) => new Promise((res) => c.rollback(() => res()));

const withTx = async (fn) => {
  const conn = await getConn();
  try {
    await begin(conn);
    const out = await fn(conn);
    await commit(conn);
    return out;
  } catch (err) {
    await rollback(conn);
    throw err;
  } finally {
    conn.release();
  }
};

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const codedError = (code, message) => Object.assign(new Error(message), { code });

exports.getBalance = async (userId) => {
  const conn = await getConn();
  try {
    const [row] = await q(conn, "SELECT creditBalance FROM marketplaceusers WHERE id = ?", [userId]);
    return row ? Number(row.creditBalance) || 0 : 0;
  } finally {
    conn.release();
  }
};

exports.getTransactions = async (userId, limit = 20) => {
  const conn = await getConn();
  try {
    return await q(
      conn,
      `SELECT id, reference, type, status, amount, balanceBefore, balanceAfter, createdAt
         FROM wallettransaction WHERE userId = ? ORDER BY id DESC LIMIT ?`,
      [userId, limit]
    );
  } finally {
    conn.release();
  }
};

exports.getByReference = async (reference) => {
  const conn = await getConn();
  try {
    const [row] = await q(conn, "SELECT * FROM wallettransaction WHERE reference = ? LIMIT 1", [reference]);
    return row || null;
  } finally {
    conn.release();
  }
};

exports.createPendingClear = async ({ userId, reference, checkoutId, amount }) => {
  const conn = await getConn();
  try {
    await q(
      conn,
      `INSERT INTO wallettransaction (userId, reference, checkoutId, type, status, amount)
       VALUES (?, ?, ?, 'CLEAR_NEGATIVE', 'PENDING', ?)`,
      [userId, reference, checkoutId || null, amount]
    );
  } finally {
    conn.release();
  }
};

exports.markStatus = async (reference, status) => {
  const conn = await getConn();
  try {
    await q(
      conn,
      "UPDATE wallettransaction SET status = ? WHERE reference = ? AND status = 'PENDING'",
      [status, reference]
    );
  } finally {
    conn.release();
  }
};

/**
 * Idempotent: safe to call from the webhook AND the order-status fallback.
 * Locks the ledger row + user row, credits the PAID amount to creditBalance
 * and marks the ledger row SUCCEEDED, all in one transaction.
 */
exports.settleClear = ({ reference, userId, paymentId, paidAmount }) =>
  withTx(async (conn) => {
    const [tx] = await q(conn, "SELECT * FROM wallettransaction WHERE reference = ? FOR UPDATE", [reference]);
    if (!tx) throw codedError("NOT_FOUND", `No wallet transaction for ${reference}`);
    if (String(tx.userId) !== String(userId)) throw codedError("USER_MISMATCH", "Wallet payment user mismatch");

    if (tx.status === "SUCCEEDED") {
      return { newBalance: Number(tx.balanceAfter), alreadySettled: true };
    }
    if (Math.abs(Number(tx.amount) - Number(paidAmount)) > 0.01) {
      throw codedError("AMOUNT_MISMATCH", `Expected ${tx.amount}, gateway reported ${paidAmount}`);
    }

    const [user] = await q(conn, "SELECT creditBalance FROM marketplaceusers WHERE id = ? FOR UPDATE", [userId]);
    if (!user) throw codedError("NOT_FOUND", "User not found");

    const before = Number(user.creditBalance) || 0;
    const after = round2(before + Number(tx.amount));

    await q(conn, "UPDATE marketplaceusers SET creditBalance = ? WHERE id = ?", [after, userId]);
    await q(
      conn,
      `UPDATE wallettransaction
          SET status = 'SUCCEEDED', transactionId = ?, balanceBefore = ?, balanceAfter = ?
        WHERE id = ?`,
      [paymentId || null, before, after, tx.id]
    );111

    return { newBalance: after, alreadySettled: false };
  });