const {
  plantcare,
  collectionofficer,
  dash,
} = require("../startup/database");

// Reset password with token
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { uploadFileToS3 } = require("../middlewares/s3upload");
const { deleteFromS3 } = require("../middlewares/s3delete");
const { RETAIL_CREDIT_LIMIT, WHOLESALE_CREDIT_LIMIT } = require("../const/credit-limit");

exports.getBuyerTypesByIdentifier = (identifier, type) => {
  return new Promise((resolve, reject) => {
    const sql =
      type === "email"
        ? "SELECT id, buyerType, password FROM marketplaceusers WHERE email = ?"
        : "SELECT id, buyerType, password FROM marketplaceusers WHERE CONCAT(phoneCode, phoneNumber) = ?";

    console.log("BuyerType Lookup Query:", sql);
    console.log("BuyerType Lookup Parameters:", [identifier]);

    collectionofficer.query(sql, [identifier], (err, results) => {
      if (err) {
        console.error("Database query error (buyerType lookup):", err);
        reject(err);
      } else {
        console.log("BuyerType lookup results count:", results.length);
        resolve(results || []);
      }
    });
  });
};

// DAO function for email login
exports.userLoginByEmail = (email, buyerType) => {
  return new Promise((resolve, reject) => {
    const sql =
      "SELECT * FROM marketplaceusers WHERE email = ? AND buyerType = ?";

    console.log("Email Login Query:", sql);
    console.log("Email Login Parameters:", [email, buyerType]);

    collectionofficer.query(sql, [email, buyerType], (err, results) => {
      if (err) {
        console.error("Database query error (email):", err);
        reject(err);
      } else {
        console.log("Email login results count:", results.length);
        resolve(results && results.length > 0 ? results[0] : null);
      }
    });
  });
};

// DAO function for phone number login
exports.userLoginByPhone = (phoneNumber, buyerType) => {
  return new Promise((resolve, reject) => {
    // First try to find by phone number
    const sql =
      "SELECT * FROM marketplaceusers WHERE CONCAT(phoneCode, phoneNumber) = ? AND buyerType = ?";

    console.log("Phone Login Query:", sql);
    console.log("Phone Login Parameters:", [phoneNumber, buyerType]);

    collectionofficer.query(sql, [phoneNumber, buyerType], (err, results) => {
      if (err) {
        console.error("Database query error (phone):", err);
        reject(err);
      } else {
        console.log("Phone login results count:", results.length);

        if (results && results.length > 0) {
          const user = results[0];
          console.log("Found user by phone:", {
            id: user.id,
            email: user.email,
            phoneCode: user.phoneCode,
            phoneNumber: user.phoneNumber,
            hasPassword: user.password !== null,
          });

          // If this user has no password but has an email, try to find the email record
          if (!user.password && user.email) {
            console.log("Phone user has no password, checking email record...");

            const emailSql =
              "SELECT * FROM marketplaceusers WHERE email = ? AND buyerType = ? AND password IS NOT NULL";
            collectionofficer.query(
              emailSql,
              [user.email, buyerType],
              (emailErr, emailResults) => {
                if (emailErr) {
                  reject(emailErr);
                } else if (emailResults && emailResults.length > 0) {
                  console.log(
                    "Found email record with password, using that instead",
                  );
                  resolve(emailResults[0]);
                } else {
                  console.log("No email record found with password");
                  resolve(user);
                }
              },
            );
          } else {
            resolve(user);
          }
        } else {
          resolve(null);
        }
      }
    });
  });
};

exports.signupUser = (user, hashedPassword, nextId) => {
  const retail_value = RETAIL_CREDIT_LIMIT;
  const wholesale_value = WHOLESALE_CREDIT_LIMIT;
  return new Promise((resolve, reject) => {
    const sql = `
      INSERT INTO marketplaceusers 
      (title, firstName, lastName, phoneCode, phoneNumber, phoneCode2, phoneNumber2, docType, nic, buyerType, email, password, isMarketPlaceUser, isSubscribe, companyName, companyPhoneCode, companyPhone, cusId, nearesCity, creditLimit) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
      user.title,
      user.firstName,
      user.lastName,
      user.phoneCode,
      user.phoneNumber,
      user.phoneCode2 || null,
      user.phoneNumber2 || null,
      user.docType || "NIC",
      user.nicNumber.toUpperCase(),
      user.buyerType,
      user.email,
      hashedPassword,
      1,
      user.agreeToMarketing ? 1 : 0,
      user.companyName || null,
      user.companyPhoneCode || null,
      user.companyPhoneNumber || null,
      nextId,
      user.city || null,
      user.buyerType === "Retail" ? retail_value : wholesale_value,
    ];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        reject({
          status: false,
          message: "Database error during user signup.",
          error: err,
        });
      } else if (results.affectedRows === 1) {
        resolve({
          status: true,
          message: "User registered successfully.",
          data: { userId: results.insertId },
        });
      } else {
        reject({
          status: false,
          message: "User registration failed, no rows affected.",
        });
      }
    });
  });
};

exports.updatePasswordByUserId = (userId, newPassword) => {
  return new Promise((resolve, reject) => {
    collectionofficer.query(
      "SELECT password FROM marketplaceusers WHERE id = ? AND COALESCE(isActive, 1) = 1",
      [userId],
      async (err, results) => {
        try {
          if (err) return reject(err);
          if (!results || results.length === 0)
            return resolve({ status: false, message: "User not found" });

          const current = results[0].password;
          if (current && (await bcrypt.compare(newPassword, current))) {
            return resolve({
              status: false,
              message: "New password cannot be the same as current password",
            });
          }

          const hashed = await bcrypt.hash(newPassword, 10);
          collectionofficer.query(
            "UPDATE marketplaceusers SET password = ? WHERE id = ?",
            [hashed, userId],
            (err2) =>
              err2
                ? reject(err2)
                : resolve({ status: true, message: "Password reset successfully" }),
          );
        } catch (e) {
          reject(e);
        }
      },
    );
  });
};

exports.getUserByEmail = (email) => {
  console.log("Checking for user with email:", email);
  return new Promise((resolve, reject) => {
    const sql = "SELECT * FROM marketplaceusers WHERE email = ?";
    collectionofficer.query(sql, [email], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results[0]);
      }
    });
    console.log("Query executed for email:", email);
  });
};

// Get user by Google ID
exports.getUserByGoogleId = (googleId) => {
  return new Promise((resolve, reject) => {
    const sql = "SELECT * FROM marketplaceusers WHERE googleId = ?";
    collectionofficer.query(sql, [googleId], (err, results) => {
      if (err) {
        console.error("Error getting user by Google ID:", err);
        reject({ status: false, message: "Database error", error: err });
      } else {
        resolve(results.length > 0 ? results[0] : null);
      }
    });
  });
};

// Create user with Google authentication (consistent Promise wrapper)
exports.createGoogleUser = (userData) => {
  const retail_value = RETAIL_CREDIT_LIMIT;
  const wholesale_value = WHOLESALE_CREDIT_LIMIT;

  return new Promise((resolve, reject) => {
    const sql = `
      INSERT INTO marketplaceusers 
      (email, firstName, lastName, googleId, image, buyerType, creditLimit) 
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
      userData.email,
      userData.firstName,
      userData.lastName,
      userData.googleId,
      userData.imageUrl || null,
      "Retail", // Default buyerType for Google users
      retail_value, // Default credit limit for Google users

    ];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        console.error("Error creating Google user:", err);
        reject({ status: false, message: "Database error", error: err });
      } else if (results.affectedRows === 1) {
        resolve({
          status: true,
          message: "User registered successfully with Google",
          data: { userId: results.insertId },
        });
      } else {
        resolve({
          status: false,
          message: "Failed to register user with Google",
        });
      }
    });
  });
};

// Create password reset token - old requirement
// exports.createPasswordResetToken = (email) => {
//   return new Promise((resolve, reject) => {
//     // First get the user ID from the email
//     const getUserSql = "SELECT id FROM marketplaceusers WHERE email = ?";

//     collectionofficer.query(getUserSql, [email], (err, userResults) => {
//       if (err) {
//         return reject(err);
//       }

//       if (userResults.length === 0) {
//         return reject(new Error("User not found"));
//       }

//       const userId = userResults[0].id;

//       // Check if token already exists for this user
//       const checkTokenSql = "SELECT * FROM resetpasswordtoken WHERE userId = ?";

//       collectionofficer.query(checkTokenSql, [userId], (err, tokenResults) => {
//         if (err) {
//           return reject(err);
//         }

//         // Generate a random token
//         const resetToken = crypto.randomBytes(32).toString("hex");
//         console.log("Generated token:", resetToken);
//         // Set token expiry (3 minutes from now)
//         const resetTokenExpiry = new Date(Date.now() + 180000); // 3 minutes = 180000 milliseconds

//         // Hash the token for security before storing it
//         const hashedToken = crypto
//           .createHash("sha256")
//           .update(resetToken)
//           .digest("hex");

//         console.log("Hashed token when creating :", hashedToken);

//         if (tokenResults.length > 0) {
//           // Token exists - update it
//           const updateSql = `
//             UPDATE resetpasswordtoken 
//             SET resetPasswordToken = ?, resetPasswordExpires = ?
//             WHERE userId = ?
//           `;

//           collectionofficer.query(
//             updateSql,
//             [hashedToken, resetTokenExpiry, userId],
//             (err) => {
//               if (err) {
//                 return reject(err);
//               }
//               resolve(resetToken);
//             },
//           );
//         } else {
//           // No token exists - insert new one
//           const insertSql = `
//             INSERT INTO resetpasswordtoken 
//             (userId, resetPasswordToken, resetPasswordExpires) 
//             VALUES (?, ?, ?)
//           `;

//           collectionofficer.query(
//             insertSql,
//             [userId, hashedToken, resetTokenExpiry],
//             (err) => {
//               if (err) {
//                 return reject(err);
//               }
//               resolve(resetToken);
//             },
//           );
//         }
//       });
//     });
//   });
// };

// now use to random genarated otp code for reset password
exports.createPasswordResetToken = (email) => {
  return new Promise((resolve, reject) => {
    // First get the user ID from the email
    const getUserSql = "SELECT id FROM marketplaceusers WHERE email = ?";

    collectionofficer.query(getUserSql, [email], (err, userResults) => {
      if (err) {
        return reject(err);
      }

      if (userResults.length === 0) {
        return reject(new Error("User not found"));
      }

      const userId = userResults[0].id;

      // Check if token already exists for this user
      const checkTokenSql = "SELECT * FROM resetpasswordtoken WHERE userId = ?";

      collectionofficer.query(checkTokenSql, [userId], (err, tokenResults) => {
        if (err) {
          return reject(err);
        }

        // Generate a 5-digit numeric OTP (10000 - 99999)
        const otp = Math.floor(10000 + Math.random() * 90000).toString();
        console.log("Generated OTP:", otp);

        // Set OTP expiry (3 minutes from now)
        const resetTokenExpiry = new Date(Date.now() + 180000); // 3 minutes = 180000 milliseconds

        // Hash the OTP for security before storing it
        const hashedToken = crypto
          .createHash("sha256")
          .update(otp)
          .digest("hex");

        console.log("Hashed OTP when creating :", hashedToken);

        if (tokenResults.length > 0) {
          // Token exists - update it
          const updateSql = `
            UPDATE resetpasswordtoken 
            SET resetPasswordToken = ?, resetPasswordExpires = ?
            WHERE userId = ?
          `;

          collectionofficer.query(
            updateSql,
            [hashedToken, resetTokenExpiry, userId],
            (err) => {
              if (err) {
                return reject(err);
              }
              resolve(otp); // return the plain 5-digit OTP to be emailed/SMSed
            },
          );
        } else {
          // No token exists - insert new one
          const insertSql = `
            INSERT INTO resetpasswordtoken 
            (userId, resetPasswordToken, resetPasswordExpires) 
            VALUES (?, ?, ?)
          `;

          collectionofficer.query(
            insertSql,
            [userId, hashedToken, resetTokenExpiry],
            (err) => {
              if (err) {
                return reject(err);
              }
              resolve(otp); // return the plain 5-digit OTP to be emailed/SMSed
            },
          );
        }
      });
    });
  });
};

// Verify password reset token
exports.verifyResetToken = (token) => {
  return new Promise((resolve, reject) => {
    if (!token) {
      return reject(new Error("Token is required"));
    }

    // Hash the provided token for comparison
    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

    console.log("Hashed token when verifying:", hashedToken);

    // First check if token exists
    const checkTokenSql = `
      SELECT r.userId, u.email, r.resetPasswordExpires
      FROM resetpasswordtoken r
      JOIN marketplaceusers u ON r.userId = u.id
      WHERE r.resetPasswordToken = ?
    `;

    collectionofficer.query(checkTokenSql, [hashedToken], (err, results) => {
      if (err) {
        return reject(err);
      }

      if (results.length === 0) {
        // Token doesn't exist at all
        return resolve(null);
      }

      // Token exists, now check if it's expired
      const tokenData = results[0];
      const expiryDate = new Date(tokenData.resetPasswordExpires);
      const now = new Date();

      if (expiryDate <= now) {
        // Token exists but is expired
        return reject(new Error("EXPIRED_TOKEN"));
      }

      // Token is valid and not expired
      resolve({
        userId: tokenData.userId,
        email: tokenData.email,
      });
    });
  });
};

// Reset password
exports.resetPassword = (token, newPassword) => {
  return new Promise((resolve, reject) => {
    collectionofficer.getConnection((err, connection) => {
      if (err) return reject(err);

      connection.beginTransaction((err) => {
        if (err) {
          connection.release();
          return reject(err);
        }

        const hashedToken = crypto
          .createHash("sha256")
          .update(token)
          .digest("hex");

        // First check if token exists
        const checkTokenSql = `
          SELECT userId, resetPasswordExpires 
          FROM resetpasswordtoken
          WHERE resetPasswordToken = ?
        `;

        connection.query(checkTokenSql, [hashedToken], (err, tokenResults) => {
          if (err) {
            return connection.rollback(() => {
              connection.release();
              reject(err);
            });
          }

          if (tokenResults.length === 0) {
            return connection.rollback(() => {
              connection.release();
              reject(new Error("Invalid token"));
            });
          }

          // Token exists, now check if it's expired
          const tokenData = tokenResults[0];
          const expiryDate = new Date(tokenData.resetPasswordExpires);
          const now = new Date();

          if (expiryDate <= now) {
            return connection.rollback(() => {
              connection.release();
              reject(new Error("EXPIRED_TOKEN"));
            });
          }

          const userId = tokenData.userId;

          const getUserSql =
            "SELECT password FROM marketplaceusers WHERE id = ?";

          connection.query(getUserSql, [userId], (err, userResults) => {
            if (err || userResults.length === 0) {
              return connection.rollback(() => {
                connection.release();
                reject(err || new Error("User not found"));
              });
            }

            const currentHashedPassword = userResults[0].password;

            bcrypt.compare(
              newPassword,
              currentHashedPassword,
              (err, isMatch) => {
                if (err) {
                  return connection.rollback(() => {
                    connection.release();
                    reject(err);
                  });
                }

                if (isMatch) {
                  return connection.rollback(() => {
                    connection.release();
                    reject(
                      new Error(
                        "New password cannot be the same as current password",
                      ),
                    );
                  });
                }

                bcrypt.hash(newPassword, 10, (err, hashedPassword) => {
                  if (err) {
                    return connection.rollback(() => {
                      connection.release();
                      reject(err);
                    });
                  }

                  const updatePasswordSql =
                    "UPDATE marketplaceusers SET password = ? WHERE id = ?";

                  connection.query(
                    updatePasswordSql,
                    [hashedPassword, userId],
                    (err) => {
                      if (err) {
                        return connection.rollback(() => {
                          connection.release();
                          reject(err);
                        });
                      }

                      const clearTokenSql =
                        "DELETE FROM resetpasswordtoken WHERE userId = ?";

                      connection.query(clearTokenSql, [userId], (err) => {
                        if (err) {
                          return connection.rollback(() => {
                            connection.release();
                            reject(err);
                          });
                        }

                        connection.commit((err) => {
                          connection.release();

                          if (err) {
                            return connection.rollback(() => reject(err));
                          }

                          resolve({
                            success: true,
                            message: "Password updated successfully",
                          });
                        });
                      });
                    },
                  );
                });
              },
            );
          });
        });
      });
    });
  });
};

// Add this method to your athDao file
exports.getUserByPhoneNumber = (phoneNumber, phoneCode) => {
  console.log(
    "Checking for user with phone number:",
    phoneNumber,
    "and phone code:",
    phoneCode,
  );
  return new Promise((resolve, reject) => {
    const sql =
      "SELECT * FROM marketplaceusers WHERE phoneNumber = ? AND phoneCode = ?";
    collectionofficer.query(sql, [phoneNumber, phoneCode], (err, results) => {
      if (err) {
        console.error("Database error in getUserByPhoneNumber:", err);
        reject({
          status: false,
          message: "Database error while checking phone number",
          error: err.message,
        });
      } else {
        console.log("Phone number query results:", results);
        resolve(results[0] || null);
      }
    });
  });
};

exports.updatePasswordByPhoneNumber = (phoneNumber, newPassword) => {
  return new Promise((resolve, reject) => {
    const sql = "SELECT password FROM marketplaceusers WHERE phoneNumber = ?";

    collectionofficer.query(sql, [phoneNumber], async (err, results) => {
      try {
        if (err) return reject(err);

        if (results.length === 0) {
          return resolve({
            status: false,
            message: "User not found",
          });
        }

        const currentHashedPassword = results[0].password;

        const isSame = await bcrypt.compare(newPassword, currentHashedPassword);

        if (isSame) {
          return resolve({
            status: false,
            message: "New password cannot be the same as current password",
          });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);

        const updateSql =
          "UPDATE marketplaceusers SET password=? WHERE phoneNumber=?";

        collectionofficer.query(
          updateSql,
          [hashedPassword, phoneNumber],
          (err, result) => {
            if (err) return reject(err);

            resolve({
              status: true,
              message: "Password reset successfully",
            });
          },
        );
      } catch (error) {
        reject(error);
      }
    });
  });
};

exports.getUserByPhoneNumberAuth = (phoneNumber) => {
  console.log("Checking for user with phone number:", phoneNumber);
  return new Promise((resolve, reject) => {
    const sql = "SELECT * FROM marketplaceusers WHERE phoneNumber = ?";
    collectionofficer.query(sql, [phoneNumber], (err, results) => {
      if (err) {
        console.error("Database error in getUserByPhoneNumber:", err);
        reject({
          status: false,
          message: "Database error while checking phone number",
          error: err.message,
        });
      } else {
        console.log("Phone number query results:", results);
        resolve(results[0] || null);
      }
    });
  });
};

exports.getUserProfileDao = (id) => {
  return new Promise((resolve, reject) => {
    const sql =
      "SELECT title, firstName, lastName, email, phoneNumber, phoneCode, buyerType, companyName, phoneCode2, phoneNumber2, companyPhoneCode, companyPhone, image, nic, docType FROM marketplaceusers WHERE id = ?";
    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results[0]);
      }
    });
  });
};

exports.updatePasswordDao = (id, currentPassword, newPassword) => {
  return new Promise((resolve, reject) => {
    const getPasswordSql = "SELECT password FROM marketplaceusers WHERE id = ?";
    collectionofficer.query(getPasswordSql, [id], async (err, results) => {
      try {
        if (err) return reject(err);
        if (results.length === 0) return reject(new Error("User not found"));

        const storedHashedPassword = results[0].password;

        const isMatch = await bcrypt.compare(
          currentPassword,
          storedHashedPassword,
        );
        if (!isMatch) return reject(new Error("Current password is incorrect"));

        const hashedNewPassword = await bcrypt.hash(newPassword, 10);

        const updateSql =
          "UPDATE marketplaceusers SET password = ? WHERE id = ?";
        collectionofficer.query(updateSql, [hashedNewPassword, id], (err, result) => {
          if (err) return reject(err);
          resolve("Password updated successfully");
        });
      } catch (error) {
        reject(error);
      }
    });
  });
};

exports.editUserProfileDao = (id, user, buyerType) => {
  return new Promise((resolve, reject) => {
    let sql, params;

    if (buyerType === "Wholesale") {
      // Update for wholesale users (includes company fields and secondary phone)
      sql = `
        UPDATE marketplaceusers 
        SET title = ?, firstName = ?, lastName = ?, email = ?, phoneCode = ?, phoneNumber = ?, 
            companyName = ?, companyPhoneCode = ?, companyPhone = ?, 
            phoneCode2 = ?, phoneNumber2 = ?, image = ?
        WHERE id = ?`;

      params = [
        user.title,
        user.firstName,
        user.lastName,
        user.email,
        user.phoneCode,
        user.phoneNumber,
        user.companyName,
        user.companyPhoneCode,
        user.companyPhone,
        user.phoneCode2,
        user.phoneNumber2,
        user.image,
        id,
      ];
    } else {
      // Update for retail users (basic fields only)
      sql = `
        UPDATE marketplaceusers 
        SET title = ?, firstName = ?, lastName = ?, email = ?, phoneCode = ?, phoneNumber = ?, image = ?, nic = ?, nearesCity = ?
        WHERE id = ?`;

      params = [
        user.title,
        user.firstName,
        user.lastName,
        user.email,
        user.phoneCode,
        user.phoneNumber,
        user.image,
        user.nic,
        user.nearesCity,
        id,
      ];
    }

    collectionofficer.query(sql, params, (err, result) => {
      if (err) {
        console.error("Database Error:", err.message, err.stack);
        reject(err);
      } else {
        resolve(result);
      }
    });
  });
};

exports.getUserById = (userId) => {
  return new Promise((resolve, reject) => {
    const sql = "SELECT * FROM marketplaceusers WHERE id = ?";
    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results[0]);
      }
    });
  });
};

exports.checkEmailExists = (email, excludeUserId) => {
  return new Promise((resolve, reject) => {
    const sql = `SELECT id FROM marketplaceusers WHERE email = ? AND id != ? LIMIT 1`;
    collectionofficer.query(sql, [email, excludeUserId], (err, results) => {
      if (err) return reject(err);
      resolve(results.length > 0);
    });
  });
};

exports.checkPhoneExists = (phoneCode, phoneNumber, excludeUserId = null) => {
  return new Promise((resolve, reject) => {
    let sql = `SELECT id FROM marketplaceusers WHERE phoneCode = ? AND phoneNumber = ?`;
    const params = [phoneCode, phoneNumber];

    if (excludeUserId) {
      sql += ` AND id != ?`;
      params.push(excludeUserId);
    }

    collectionofficer.query(sql, params, (err, results) => {
      if (err) return reject(err);
      resolve(results.length > 0);
    });
  });
};

// get billing details
exports.getBillingDetails = (userId) => {
  return new Promise((resolve, reject) => {
    const userSql = `SELECT id, title, firstName, lastName, nearesCity FROM marketplaceusers WHERE id = ?`;

    collectionofficer.query(userSql, [userId], (err, userResults) => {
      if (err) return reject(err);
      if (userResults.length === 0) return resolve(null);

      const user = userResults[0];
      const userData = {
        id: user.id,
        title: user.title,
        firstName: user.firstName,
        lastName: user.lastName,
        nearesCity: user.nearesCity || null,
      };

      const houseSql = `SELECT id, billingTitle, billingName, billingPhoneCode1 as phoneCode, billingPhone1 as phoneNumber, billingPhoneCode2 as phoneCode2, billingPhone2 as phoneNumber2, saveAs, houseNo, streetName, city, latitude, longitude FROM house WHERE customerId = ?`;
      const aptSql = `SELECT id, billingTitle, billingName, billingPhoneCode1 as phoneCode, billingPhone1 as phoneNumber, billingPhoneCode2 as phoneCode2, billingPhone2 as phoneNumber2, saveAs, buildingNo, buildingName, unitNo, floorNo, houseNo, streetName, city, latitude, longitude FROM apartment WHERE customerId = ?`;

      collectionofficer.query(houseSql, [userId], (err, houseResults) => {
        if (err) return reject(err);

        collectionofficer.query(aptSql, [userId], (err, aptResults) => {
          if (err) return reject(err);

          const addresses = [
            ...houseResults.map((row) => ({
              id: row.id,
              buildingType: "House",
              billingTitle: row.billingTitle,
              billingName: row.billingName,
              phoneCode: row.phoneCode,
              phoneNumber: row.phoneNumber,
              phoneCode2: row.phoneCode2,
              phoneNumber2: row.phoneNumber2,
              geoLatitude: row.latitude,
              geoLongitude: row.longitude,
              address: {
                id: row.id,
                saveAs: row.saveAs,
                houseNo: row.houseNo,
                streetName: row.streetName,
                city: row.city,
              },
            })),
            ...aptResults.map((row) => ({
              id: row.id,
              buildingType: "Apartment",
              billingTitle: row.billingTitle,
              billingName: row.billingName,
              phoneCode: row.phoneCode,
              phoneNumber: row.phoneNumber,
              phoneCode2: row.phoneCode2,
              phoneNumber2: row.phoneNumber2,
              geoLatitude: row.latitude,
              geoLongitude: row.longitude,
              address: {
                id: row.id,
                saveAs: row.saveAs,
                buildingNo: row.buildingNo,
                buildingName: row.buildingName,
                unitNo: row.unitNo,
                floorNo: row.floorNo,
                houseNo: row.houseNo,
                streetName: row.streetName,
                city: row.city,
              },
            })),
          ];

          resolve({
            ...userData,
            addresses,
          });
        });
      });
    });
  });
};

exports.checkDeliveredOrder = (userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        CASE WHEN EXISTS (
          SELECT 1
          FROM orders o
          JOIN processorders p ON p.orderId = o.id
          WHERE o.userId = ?
            AND o.delivaryMethod = 'Delivery'
            AND p.status = 'Delivered'
        ) THEN 1 ELSE 0 END AS isDelivered
    `;

    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) return reject(err);
      const isDelivered = results.length > 0 && Number(results[0].isDelivered) === 1;
      resolve(isDelivered);
    });
  });
};

exports.getAllCities = () => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        d.id, 
        d.city, 
        d.district, 
        d.province,
        CASE 
          WHEN d.id IN (
            SELECT DISTINCT d2.id 
            FROM centerowncity c 
            LEFT JOIN deliverycharge d2 ON c.cityId = d2.id
          ) THEN 1 
          ELSE 0 
        END AS isAvailable
      FROM deliverycharge d
      ORDER BY d.city ASC
    `;

    collectionofficer.query(sql, (err, results) => {
      if (err) {
        console.error("Database error in getAllCitiesDao:", err);
        return reject({
          status: false,
          message: "Database error while fetching all cities",
          error: err.message,
        });
      }
      resolve(results);
    });
  });
};

exports.addBillingDetails = (userId, details) => {
  return new Promise((resolve, reject) => {
    const newPhone1 = details.phoneNumber;
    const newPhone2 = details.phoneNumber2 || "";

    if (newPhone1 && newPhone2 && newPhone1 === newPhone2) {
      return reject(
        new Error("Primary and secondary phone numbers must be different"),
      );
    }

    const buildingTypeNow =
      details.buildingType.toLowerCase() === "house" ? "House" : "Apartment";
    const table = buildingTypeNow === "House" ? "house" : "apartment";

    if (table === "house") {
      const sql = `INSERT INTO house (customerId, billingTitle, billingName, billingPhoneCode1, billingPhone1, billingPhoneCode2, billingPhone2, saveAs, houseNo, streetName, city, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const values = [
        userId,
        details.billingTitle,
        details.billingName,
        details.phoneCode,
        newPhone1,
        details.phoneCode2 || "",
        newPhone2,
        details.address.saveAs || "",
        details.address.houseNo || "",
        details.address.streetName || "",
        details.address.city || "",
        details.geoLatitude || null,
        details.geoLongitude || null,
      ];
      collectionofficer.query(sql, values, (err, result) => {
        if (err) return reject(err);
        resolve({
          status: true,
          message: "Address added successfully",
          addressId: result.insertId,
          buildingType: buildingTypeNow,
        });
      });
    } else {
      const sql = `INSERT INTO apartment (customerId, billingTitle, billingName, billingPhoneCode1, billingPhone1, billingPhoneCode2, billingPhone2, saveAs, buildingNo, buildingName, unitNo, floorNo, houseNo, streetName, city, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const values = [
        userId,
        details.billingTitle,
        details.billingName,
        details.phoneCode,
        newPhone1,
        details.phoneCode2 || "",
        newPhone2,
        details.address.saveAs || "",
        details.address.buildingNo || "",
        details.address.buildingName || "",
        details.address.unitNo || "",
        details.address.floorNo || null,
        details.address.houseNo || "",
        details.address.streetName || "",
        details.address.city || "",
        details.geoLatitude || null,
        details.geoLongitude || null,
      ];
      collectionofficer.query(sql, values, (err, result) => {
        if (err) return reject(err);
        resolve({
          status: true,
          message: "Address added successfully",
          addressId: result.insertId,
          buildingType: buildingTypeNow,
        });
      });
    }
  });
};

exports.updateBillingDetails = (userId, addressId, details) => {
  return new Promise((resolve, reject) => {
    if (!addressId) {
      return reject(new Error("Address id is required for update"));
    }

    const newPhone1 = details.phoneNumber;
    const newPhone2 = details.phoneNumber2 || "";

    if (newPhone1 && newPhone2 && newPhone1 === newPhone2) {
      return reject(
        new Error("Primary and secondary phone numbers must be different"),
      );
    }

    const buildingTypeNow =
      details.buildingType.toLowerCase() === "house" ? "House" : "Apartment";
    const table = buildingTypeNow === "House" ? "house" : "apartment";

    if (table === "house") {
      const sql = `UPDATE house SET billingTitle=?, billingName=?, billingPhoneCode1=?, billingPhone1=?, billingPhoneCode2=?, billingPhone2=?, saveAs=?, houseNo=?, streetName=?, city=?, latitude=?, longitude=? WHERE id=? AND customerId=?`;
      const values = [
        details.billingTitle,
        details.billingName,
        details.phoneCode,
        newPhone1,
        details.phoneCode2 || "",
        newPhone2,
        details.address.saveAs || "",
        details.address.houseNo || "",
        details.address.streetName || "",
        details.address.city || "",
        details.geoLatitude || null,
        details.geoLongitude || null,
        addressId,
        userId,
      ];
      collectionofficer.query(sql, values, (err, result) => {
        if (err) return reject(err);
        if (result.affectedRows === 0) {
          return reject(new Error("Address not found"));
        }
        resolve({
          status: true,
          message: "Address updated successfully",
          addressId,
          buildingType: buildingTypeNow,
        });
      });
    } else {
      const sql = `UPDATE apartment SET billingTitle=?, billingName=?, billingPhoneCode1=?, billingPhone1=?, billingPhoneCode2=?, billingPhone2=?, saveAs=?, buildingNo=?, buildingName=?, unitNo=?, floorNo=?, houseNo=?, streetName=?, city=?, latitude=?, longitude=? WHERE id=? AND customerId=?`;
      const values = [
        details.billingTitle,
        details.billingName,
        details.phoneCode,
        newPhone1,
        details.phoneCode2 || "",
        newPhone2,
        details.address.saveAs || "",
        details.address.buildingNo || "",
        details.address.buildingName || "",
        details.address.unitNo || "",
        details.address.floorNo || null,
        details.address.houseNo || "",
        details.address.streetName || "",
        details.address.city || "",
        details.geoLatitude || null,
        details.geoLongitude || null,
        addressId,
        userId,
      ];
      collectionofficer.query(sql, values, (err, result) => {
        if (err) return reject(err);
        if (result.affectedRows === 0) {
          return reject(new Error("Address not found"));
        }
        resolve({
          status: true,
          message: "Address updated successfully",
          addressId,
          buildingType: buildingTypeNow,
        });
      });
    }
  });
};

exports.deleteBillingAddress = (userId, addressId, buildingType) => {
  return new Promise((resolve, reject) => {
    if (!addressId || !buildingType) {
      return reject(new Error("Address id and building type are required"));
    }

    const type = buildingType.toLowerCase();
    const table =
      type === "house" ? "house" : type === "apartment" ? "apartment" : null;

    if (!table) {
      return reject(new Error("Invalid building type"));
    }

    const sql = `DELETE FROM ${table} WHERE id = ? AND customerId = ?`;
    collectionofficer.query(sql, [addressId, userId], (err, result) => {
      if (err) return reject(err);
      if (result.affectedRows === 0) {
        return reject(new Error("Address not found"));
      }
      resolve({ status: true, message: "Address deleted successfully" });
    });
  });
};

exports.unsubscribeUser = (email, action) => {
  return new Promise((resolve, reject) => {
    if (!["unsubscribe", "stay"].includes(action)) {
      return reject({
        status: false,
        message: 'Invalid action. Must be "unsubscribe" or "stay".',
      });
    }

    const isSubscribe = action === "unsubscribe" ? 0 : 1;
    const sql = `
      UPDATE marketplaceusers 
      SET isSubscribe = ?
      WHERE email = ?
    `;

    collectionofficer.query(sql, [isSubscribe, email], (err, results) => {
      if (err) {
        return reject({
          status: false,
          message: "Database error during subscription update.",
          error: err,
        });
      }

      if (results.affectedRows === 0) {
        return reject({
          status: false,
          message: "No user found with this email.",
        });
      }

      resolve({
        status: true,
        message:
          action === "unsubscribe"
            ? "Successfully unsubscribed from promotional emails."
            : "Successfully maintained subscription.",
      });
    });
  });
};

exports.createComplaint = async (
  userId,
  complaicategoryId,
  complain,
  images,
  refId,
) => {
  return new Promise((resolve, reject) => {
    if (!userId || !complaicategoryId || !complain) {
      return reject({
        status: false,
        message:
          "Missing required fields: userId, complaintCategoryId, or complaint.",
      });
    }

    const insertComplaintSql = `
      INSERT INTO marcketplacecomplain (userId, complaicategoryId, complain, refId, status)
      VALUES (?, ?, ?, ?, 'Opened')
    `;

    collectionofficer.query(
      insertComplaintSql,
      [userId, complaicategoryId, complain, refId],
      (err, result) => {
        if (err) {
          return reject({
            status: false,
            message: "Database error during complaint creation.",
            error: err.message,
          });
        }

        const complainId = result.insertId;

        if (!images || images.length === 0) {
          return resolve({
            status: true,
            message: "Complaint created successfully without images.",
            complainId,
          });
        }

        const imageUrls = images.map((imageUrl) => [complainId, imageUrl]);

        const insertImagesSql = `
        INSERT INTO marcketplacecomplainimages (complainId, image)
        VALUES ?
      `;

        collectionofficer.query(insertImagesSql, [imageUrls], (err) => {
          if (err) {
            return reject({
              status: false,
              message: "Database error during image insertion.",
              error: err.message,
            });
          }

          resolve({
            status: true,
            message: "Complaint and images created successfully.",
            complainId,
          });
        });
      },
    );
  });
};

exports.getComplaintById = async (complainId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        c.id,
        c.userId,
        c.complaiCategoryId, 
        cc.categoryEnglish AS categoryName,
        c.complain,
        c.createdAt,
        c.reply,
        c.status,
        ci.image
      FROM 
        marcketplacecomplain c 
      LEFT JOIN 
        marcketplacecomplainimages ci 
      ON 
        c.id = ci.complainId
      LEFT JOIN 
        agro_world_admin.complaincategory cc 
      ON 
        c.complaiCategoryId = cc.id
      WHERE 
        c.id = ?
    `;

    collectionofficer.query(sql, [complainId], (err, results) => {
      if (err) {
        console.error("Database query error:", err);
        return reject({
          status: false,
          message: "Database error during complaint retrieval.",
          error: err.message,
        });
      }

      if (results.length === 0) {
        return resolve({
          status: false,
          message: "No complaint found for the given ID.",
        });
      }

      const complaintInfo = {
        id: results[0].id,
        userId: results[0].userId,
        complaiCategoryId: results[0].complaiCategoryId,
        categoryName: results[0].categoryName,
        complain: results[0].complain,
        createdAt: results[0].createdAt,
        reply: results[0].reply,
        status: results[0].status,
        images: results.map((row) => row.image).filter(Boolean),
      };

      resolve({
        status: true,
        message: "Complaint retrieved successfully.",
        data: complaintInfo,
      });
    });
  });
};

exports.getComplaintsByUserId = async (userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        refId AS complainId,
        c.id,
        c.userId,
        c.complaiCategoryId,
        cc.categoryEnglish AS categoryName,
        c.complain,
        c.createdAt,
        c.reply,
        c.status,
        ci.image,
        c.replyTime,
        u.firstName AS customerName
      FROM 
        marcketplacecomplain c 
      LEFT JOIN 
        marcketplacecomplainimages ci 
      ON 
        c.id = ci.complainId
      LEFT JOIN 
        marketplaceusers u 
      ON 
        c.userId = u.id
      LEFT JOIN 
        agro_world_admin.complaincategory cc 
      ON 
        c.complaiCategoryId = cc.id
      WHERE 
        c.userId = ?
      ORDER BY 
        c.id
    `;

    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) {
        console.error("Database query error:", err);
        return reject({
          status: false,
          message: "Database error during complaints retrieval.",
          error: err.message,
        });
      }

      if (results.length === 0) {
        return resolve({
          status: false,
          message: "No complaints found for the given user ID.",
        });
      }

      // Group results by complaint ID (actual DB id) to handle multiple images
      const complaintsMap = {};
      results.forEach((row) => {
        if (!complaintsMap[row.id]) {
          complaintsMap[row.id] = {
            complainId: row.complainId,
            userId: row.userId,
            complaiCategoryId: row.complaiCategoryId,
            categoryName: row.categoryName,
            complain: row.complain,
            createdAt: row.createdAt,
            reply: row.reply,
            replyTime: row.replyTime,
            status: row.status,
            images: [],
            customerName: row.customerName,
          };
        }
        if (row.image) {
          complaintsMap[row.id].images.push(row.image);
        }
      });

      const complaints = Object.values(complaintsMap);

      resolve({
        status: true,
        message: "Complaints retrieved successfully.",
        data: complaints,
      });
    });
  });
};

exports.getCategoryEnglishByAppId = (appId = 3) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT cc.id, cc.categoryEnglish
      FROM agro_world_admin.complaincategory cc
      JOIN agro_world_admin.systemapplications sa ON cc.appId = sa.id
      WHERE sa.id = ?
    `;

    collectionofficer.query(sql, [appId], (err, results) => {
      if (err) {
        console.error("SQL error in getCategoryEnglishByAppId:", err);
        return reject({
          status: false,
          message: "Database error during fetching categoryEnglish by appId.",
          error: err.message,
        });
      }

      resolve({
        status: true,
        data: results,
      });
    });
  });
};

exports.getMarketPlaceUserLastCusIdDao = () => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT cusId
      FROM marketplaceusers
      WHERE cusId LIKE 'MAR-%'
      ORDER BY CAST(SUBSTRING(cusId, 5) AS UNSIGNED) DESC
      LIMIT 1
    `;
    collectionofficer.query(sql, (err, results) => {
      if (err) return reject(err);
      resolve(results[0] ? results[0].cusId : null);
    });
  });
};

exports.getComplainLastCusIdDao = (cusId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT refId
      FROM marcketplacecomplain
      WHERE refId LIKE '${cusId}%'
      ORDER BY CAST(SUBSTRING(refId, LENGTH('${cusId}') + 1) AS UNSIGNED) DESC
      LIMIT 1
    `;
    collectionofficer.query(sql, (err, results) => {
      if (err) {
        console.log(err);
        return reject(err);
      } else {
        resolve(results[0] ? results[0].refId : null);
      }
    });
  });
};

exports.getCartPackageInfoDao = (id) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        SUM((MP.productPrice + MP.packingFee + MP.serviceFee) * CP.qty) AS price, 
        SUM(CP.qty) AS count
      FROM cart C, cartpackage CP, marketplacepackages MP
      WHERE C.userId = ? AND C.id = CP.cartId AND CP.packageId = MP.id
    `;
    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        console.log(err);
        return reject(err);
      } else {
        let packObj = {
          price: 0.0,
          count: 0,
        };
        if (results.length !== 0) {
          if (results[0].price === null) {
            results[0].price = 0.0;
          }
          packObj.price = results[0].price;
          packObj.count = results[0].count;
        }
        console.log("packObj", packObj);

        resolve(packObj);
      }
    });
  });
};

exports.getCartAdditionalInfoDao = (id) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        COALESCE(SUM(
          CASE 
            WHEN AI.unit = 'g' THEN MPI.discountedPrice * (AI.qty / 1000)
            ELSE MPI.discountedPrice * AI.qty
          END
        ), 0) AS price, 
        COALESCE(COUNT(AI.id), 0) AS count
      FROM cart C
      LEFT JOIN cartadditionalitems AI ON C.id = AI.cartId
      LEFT JOIN marketplaceitems MPI ON AI.productId = MPI.id
      WHERE C.userId = ?
    `;
    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        console.log(err);
        return reject(err);
      } else {
        let itemObj = {
          price: 0.0,
          count: 0,
        };
        if (results.length !== 0) {
          itemObj.price = Number(results[0].price) || 0.0;
          itemObj.count = Number(results[0].count) || 0;
        }
        console.log("itemObj", itemObj);
        resolve(itemObj);
      }
    });
  });
};

exports.getUserCreditBalanceDao = (userId) => {
  return new Promise((resolve, reject) => {
    const sql =
      "SELECT creditBalance FROM marketplaceusers WHERE id = ? LIMIT 1";
    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) return reject(err);
      resolve(results[0] || { creditBalance: 0 });
      console.log(
        "User credit balance for userId",
        userId,
        ":",
        results[0] || { creditBalance: 0 },
      );
    });
  });
};

exports.searchCitiesDao = (searchTerm) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        d.id,
        d.city,
        d.district,
        d.province,
        CASE WHEN MAX(c.id) IS NOT NULL THEN 1 ELSE 0 END AS isAvailable
      FROM deliverycharge d
      LEFT JOIN centerowncity c ON c.cityId = d.id
      WHERE d.city LIKE ?
      GROUP BY d.id, d.city, d.district, d.province
      ORDER BY isAvailable DESC, d.city ASC
      LIMIT 20
    `;

    const likeTerm = `%${searchTerm}%`;

    collectionofficer.query(sql, [likeTerm], (err, results) => {
      if (err) {
        console.error("Database error in searchCitiesDao:", err);
        return reject({
          status: false,
          message: "Database error while searching cities",
          error: err.message,
        });
      }
      resolve(results);
    });
  });
};

exports.getAllCitiesDao = () => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        d.id,
        d.city,
        d.district,
        d.province,
        CASE WHEN MAX(c.id) IS NOT NULL THEN 1 ELSE 0 END AS isAvailable
      FROM deliverycharge d
      LEFT JOIN centerowncity c ON c.cityId = d.id
      GROUP BY d.id, d.city, d.district, d.province
      ORDER BY d.city ASC
    `;

    collectionofficer.query(sql, (err, results) => {
      if (err) {
        console.error("Database error in getAllCitiesDao:", err);
        return reject({
          status: false,
          message: "Database error while fetching all cities",
          error: err.message,
        });
      }
      resolve(results);
    });
  });
};

exports.checkCityAvailabilityDao = (cityId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT 
        d.id,
        d.city,
        d.district,
        d.province,
        CASE WHEN MAX(c.id) IS NOT NULL THEN 1 ELSE 0 END AS isAvailable
      FROM deliverycharge d
      LEFT JOIN centerowncity c ON c.cityId = d.id
      WHERE d.id = ?
      GROUP BY d.id, d.city, d.district, d.province
      LIMIT 1
    `;

    collectionofficer.query(sql, [cityId], (err, results) => {
      if (err) {
        console.error("Database error in checkCityAvailabilityDao:", err);
        return reject({
          status: false,
          message: "Database error while checking city availability",
          error: err.message,
        });
      }

      if (results.length === 0) {
        return resolve(null);
      }

      resolve(results[0]);
    });
  });
};

exports.saveEmailOtp = (referenceId, email, otp, expiresAt) => {
  return new Promise((resolve, reject) => {
    // Store OTP temporarily using a NULL userId (user doesn't exist yet during signup)
    const sql = `
      INSERT INTO resetpasswordtoken (userId, resetPasswordToken, otpCode, otpEmail, otpExpiresAt)
      VALUES (NULL, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        otpCode = VALUES(otpCode),
        otpEmail = VALUES(otpEmail),
        otpExpiresAt = VALUES(otpExpiresAt)
    `;
    collectionofficer.query(
      sql,
      [referenceId, otp, email, expiresAt],
      (err, result) => {
        if (err) {
          console.error("saveEmailOtp DB error:", err);
          return reject(err);
        }
        console.log(
          "✅ OTP saved to DB for email:",
          email,
          "referenceId:",
          referenceId,
        );
        resolve(result);
      },
    );
  });
};

exports.getEmailOtp = (referenceId) => {
  return new Promise((resolve, reject) => {
    const sql = `SELECT otpCode AS otp, otpExpiresAt AS expiresAt
                 FROM resetpasswordtoken
                 WHERE resetPasswordToken = ? LIMIT 1`;
    collectionofficer.query(sql, [referenceId], (err, results) => {
      if (err) return reject(err);
      resolve(results.length > 0 ? results[0] : null);
    });
  });
};

exports.deleteEmailOtp = (referenceId) => {
  return new Promise((resolve, reject) => {
    const sql = `UPDATE resetpasswordtoken
                 SET otpCode = NULL, otpEmail = NULL, otpExpiresAt = NULL
                 WHERE resetPasswordToken = ?`;
    collectionofficer.query(sql, [referenceId], (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
};

exports.updateCreditBalanceDao = (id, creditBalance) => {
  return new Promise((resolve, reject) => {

    console.log("Updating credit balance for userId:", id, "by:", creditBalance);
    const sql = `
      UPDATE marketplaceusers
      SET creditBalance = creditBalance + ?
      WHERE id = ?
    `;

    collectionofficer.query(sql, [creditBalance, id], (err, results) => {
      if (err) {
        console.error("Database error in updateCreditBalanceDao:", err);
        return reject({
          status: false,
          message: "Database error while updating credit balance",
          error: err.message,
        });
      }

      if (results.affectedRows === 0) {
        return reject({
          status: false,
          message: "User not found",
        });
      }

      // fetch the new balance if you need to return it
      collectionofficer.query(
        `SELECT creditBalance FROM marketplaceusers WHERE id = ?`,
        [id],
        (err2, rows) => {
          if (err2) {
            return reject({
              status: false,
              message: "Balance updated but failed to fetch new value",
              error: err2.message,
            });
          }
          resolve({
            userId: id,
            creditBalance: rows[0]?.creditBalance,
            affectedRows: results.affectedRows,
          });
        }
      );
    });
  });
};

exports.getUserByNic = (nic) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT id
      FROM marketplaceusers
      WHERE nic = ?
        AND COALESCE(isActive, 1) = 1
      LIMIT 1
    `;
    collectionofficer.query(sql, [nic], (err, results) => {
      if (err) {
        console.error("Database query error (getUserByNic):", err);
        return reject(err);
      }
      resolve(results && results.length > 0 ? results[0] : null);
    });
  });
};

exports.updatePasswordByNic = (nic, hashedPassword) => {
  return new Promise((resolve, reject) => {
    const sql =
      "UPDATE marketplaceusers SET password = ?, isPswUpdateed = 1 WHERE nic = ?";

    collectionofficer.query(sql, [hashedPassword, nic], (err, results) => {
      if (err) {
        console.error("Database query error (updatePasswordByNic):", err);
        reject(err);
      } else {
        resolve(results);
      }
    });
  });
};

const BLOCKING_ORDER_STATUSES = [
  "ordered",
  "assigned",
  "processing",
  "out for delivery",
  "ready to pickup",
  "collected",
  "on the way",
  "hold",
];

// small promise helper for pooled connections
const runQuery = (conn, sql, params = []) =>
  new Promise((resolve, reject) => {
    conn.query(sql, params, (err, results) =>
      err ? reject(err) : resolve(results),
    );
  });

const makeError = (code, message) => {
  const e = new Error(message);
  e.code = code;
  return e;
};

exports.getDeleteAccountEligibilityDao = (userId) => {
  return new Promise((resolve, reject) => {
    const pendingSql = `
      SELECT COUNT(*) AS pendingCount
      FROM processorders p
      JOIN orders o ON o.id = p.orderId
      WHERE o.userId = ?
        AND LOWER(TRIM(p.status)) IN (?)
    `;

    collectionofficer.query(
      pendingSql,
      [userId, BLOCKING_ORDER_STATUSES],
      (err, pendingRows) => {
        if (err) return reject(err);

        const hasPendingOrders = Number(pendingRows[0]?.pendingCount) > 0;

        collectionofficer.query(
          "SELECT creditBalance FROM marketplaceusers WHERE id = ? AND isActive = 1 LIMIT 1",
          [userId],
          (err2, userRows) => {
            if (err2) return reject(err2);
            if (userRows.length === 0) {
              return reject(makeError("USER_NOT_FOUND", "User not found"));
            }

            const creditBalance = Number(userRows[0].creditBalance) || 0;
            const hasNegativeCredit = creditBalance < 0;

            resolve({
              hasPendingOrders,
              hasNegativeCredit,
              creditBalance,
              canDelete: !hasPendingOrders && !hasNegativeCredit,
            });
          },
        );
      },
    );
  });
};

exports.deleteAccountDao = (userId) => {
  return new Promise((resolve, reject) => {
    collectionofficer.getConnection(async (connErr, conn) => {
      if (connErr) return reject(connErr);

      try {
        await new Promise((res, rej) =>
          conn.beginTransaction((e) => (e ? rej(e) : res())),
        );

        // Lock the user row so credit balance can't change mid-delete
        const users = await runQuery(
          conn,
          "SELECT id, image, creditBalance FROM marketplaceusers WHERE id = ? AND isActive = 1 FOR UPDATE",
          [userId],
        );
        if (users.length === 0) {
          throw makeError("USER_NOT_FOUND", "User not found or already deleted");
        }
        const user = users[0];

        // Validation 1: pending orders
        const pending = await runQuery(
          conn,
          `SELECT COUNT(*) AS pendingCount
           FROM processorders p
           JOIN orders o ON o.id = p.orderId
           WHERE o.userId = ? AND LOWER(TRIM(p.status)) IN (?)`,
          [userId, BLOCKING_ORDER_STATUSES],
        );
        if (Number(pending[0].pendingCount) > 0) {
          throw makeError(
            "PENDING_ORDERS",
            "You have processing orders. Once all of them are completed, you may delete your account.",
          );
        }

        // Validation 2: negative credit balance
        if (Number(user.creditBalance) < 0) {
          throw makeError(
            "NEGATIVE_CREDIT",
            "You have a negative credit balance on your account. Please clear the outstanding balance before deleting your account.",
          );
        }

        // Delete related records
        await runQuery(conn, "DELETE FROM house WHERE customerId = ?", [userId]);
        await runQuery(conn, "DELETE FROM apartment WHERE customerId = ?", [userId]);
        await runQuery(conn, "DELETE FROM dashuserhouse WHERE customerId = ?", [userId]);
        await runQuery(conn, "DELETE FROM dashuserapartment WHERE customerId = ?", [userId]);
        await runQuery(conn, "DELETE FROM preferlist WHERE userId = ?", [userId]);
        await runQuery(conn, "DELETE FROM excludelist WHERE userId = ?", [userId]);
        await runQuery(conn, "DELETE FROM resetpasswordtoken WHERE userId = ?", [userId]);

        // Anonymise user: keep only id, nic, cusId, created_at
        await runQuery(
          conn,
          `UPDATE marketplaceusers SET
             salesAgent = NULL,
             googleId = NULL,
             title = NULL,
             firstName = NULL,
             lastName = NULL,
             phoneCode = NULL,
             phoneCode2 = NULL,
             phoneNumber = NULL,
             phoneNumber2 = NULL,
             email = NULL,
             password = NULL,
             image = NULL,
             isDashUser = NULL,
             isMarketPlaceUser = NULL,
             isPswUpdateed = NULL,
             companyPhoneCode = NULL,
             companyPhone = NULL,
             companyName = NULL,
             isSubscribe = NULL,
             firstTimeUser = NULL,
             rateofCus = NULL,
             creditBalance = 0.00,
             creditLimit = 0.00,
             nearesCity = NULL,
             creditLimitBonusTier = 0.00,
             isActive = 0,
             deletedAt = NOW()
           WHERE id = ?`,
          [userId],
        );

        await new Promise((res, rej) =>
          conn.commit((e) => (e ? rej(e) : res())),
        );

        conn.release();
        resolve({ imageUrl: user.image || null });
      } catch (err) {
        conn.rollback(() => {
          conn.release();
          reject(err);
        });
      }
    });
  });
};

exports.getDeletedUserByNic = (nic, docType = "NIC") => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT
        u.id,
        u.cusId,
        u.created_at AS memberSince,
        u.deletedAt  AS deletedOn,
        (
          SELECT COUNT(*)
          FROM processorders po
          INNER JOIN orders o ON o.id = po.orderId
          WHERE o.userId = u.id
        ) AS pastOrders
      FROM marketplaceusers u
      WHERE u.nic = ?
        AND COALESCE(u.docType, 'NIC') = ?
        AND u.isActive = 0
        AND u.deletedAt IS NOT NULL
      ORDER BY u.deletedAt DESC
      LIMIT 1
    `;
    collectionofficer.query(sql, [nic, docType], (err, results) => {
      if (err) {
        console.error("Database query error (getDeletedUserByNic):", err);
        return reject(err);
      }
      resolve(results && results.length > 0 ? results[0] : null);
    });
  });
};


exports.restoreDeletedUser = (userId, user, hashedPassword) => {
  return new Promise((resolve, reject) => {
    const sql = `
  UPDATE marketplaceusers SET
    title = ?,
    firstName = ?,
    lastName = ?,
    phoneCode = ?,
    phoneNumber = ?,
    phoneCode2 = ?,
    phoneNumber2 = ?,
     docType = ?,
    buyerType = ?,
    email = ?,
    password = ?,
    isMarketPlaceUser = 1,
    isSubscribe = ?,
    companyName = ?,
    companyPhoneCode = ?,
    companyPhone = ?,
    nearesCity = ?,
    isDashUser = 0,
    isPswUpdateed = 0,
    firstTimeUser = 0,
    rateofCus = 'NOR',
    creditBalance = 0.00,
    creditLimit = ?,
    creditLimitBonusTier = 0.00,
    isActive = 1,
    deletedAt = NULL,
    created_at = NOW()
  WHERE id = ?
    AND isActive = 0
    AND deletedAt IS NOT NULL
`;

    const values = [
      user.title,
      user.firstName,
      user.lastName,
      user.phoneCode,
      user.phoneNumber,
      user.phoneCode2 || null,
      user.phoneNumber2 || null,
      user.docType || "NIC",
      user.buyerType,
      user.email,
      hashedPassword,
      user.agreeToMarketing ? 1 : 0,
      user.companyName || null,
      user.companyPhoneCode || null,
      user.companyPhoneNumber || null,
      user.city || null,
      user.buyerType === "Retail" ? RETAIL_CREDIT_LIMIT : WHOLESALE_CREDIT_LIMIT,
      userId,
    ];

    collectionofficer.query(sql, values, (err, results) => {
      if (err) {
        return reject({
          status: false,
          message: "Database error while restoring account.",
          error: err,
        });
      }
      if (results.affectedRows !== 1) {
        return reject({
          status: false,
          message: "Account could not be restored. It may already be active.",
        });
      }
      resolve({
        status: true,
        message: "Your account has been restored successfully.",
        data: { userId },
      });
    });
  });
};


exports.addPendingWholesaleUser = (userId, brImgUrl) => {
  return new Promise((resolve, reject) => {
    const sql = `
      INSERT INTO pendingwholesaleusers (userId, brImg, approveStatus)
      VALUES (?, ?, 'To Review')
    `;
    collectionofficer.query(sql, [userId, brImgUrl], (err, result) => {
      if (err) {
        return reject({
          status: false,
          message: "Database error while saving business registration.",
          error: err,
        });
      }
      resolve({ status: true, id: result.insertId });
    });
  });
};


exports.getLatestWholesaleApproval = (userId) => {
  return new Promise((resolve, reject) => {
    const sql = `
      SELECT id, approveStatus, brImg, approvedAt, createdAt
      FROM pendingwholesaleusers
      WHERE userId = ?
      ORDER BY id DESC
      LIMIT 1
    `;
    collectionofficer.query(sql, [userId], (err, results) => {
      if (err) return reject(err);
      resolve(results && results.length > 0 ? results[0] : null);
    });
  });
};

exports.updateWholesaleBrById = (id, userId, brImgUrl) => {
  return new Promise((resolve, reject) => {
    const sql = `
      UPDATE pendingwholesaleusers
      SET brImg = ?,
          approveStatus = 'To Review',
          approvedBy = NULL,
          approvedAt = NULL,
          createdAt = NOW()
      WHERE id = ?
        AND userId = ?
        AND approveStatus = 'Reject'
    `;
    collectionofficer.query(sql, [brImgUrl, id, userId], (err, result) => {
      if (err) {
        return reject({
          status: false,
          message: "Database error while updating business registration.",
          error: err,
        });
      }
      resolve({ status: result.affectedRows === 1 });
    });
  });
};

//rest pasword for email otp
exports.getResetTokenByUserId = (userId) =>
  new Promise((resolve, reject) => {
    collectionofficer.query(
      "SELECT resetPasswordToken, resetPasswordExpires FROM resetpasswordtoken WHERE userId = ?",
      [userId],
      (err, rows) => (err ? reject(err) : resolve(rows[0] || null)),
    );
  });

exports.deleteResetTokenByUserId = (userId) =>
  new Promise((resolve, reject) => {
    collectionofficer.query(
      "DELETE FROM resetpasswordtoken WHERE userId = ?",
      [userId],
      (err) => (err ? reject(err) : resolve()),
    );
  });

exports.checkDeleverOrders = (id) => {
  return new Promise((resolve, reject) => {
    const sql =
      `SELECT COUNT(*) AS count
        FROM processorders p
        JOIN orders o ON o.id = p.orderId
        WHERE o.userId = ? AND p.status = 'Delivered'`;
    collectionofficer.query(sql, [id], (err, results) => {
      if (err) {
        reject(err);
      } else {
        resolve(results[0].count > 0 ? true : false);
      }
    });
  });
};