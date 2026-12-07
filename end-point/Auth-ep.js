const jwt = require("jsonwebtoken");
const athDao = require("../dao/Auth-dao");
const ValidateSchema = require("../validations/Auth-validation");
const bcrypt = require("bcryptjs");
const nodemailer = require("nodemailer");
const { v4: uuidv4 } = require("uuid");

const { OAuth2Client } = require("google-auth-library");
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const uploadFileToS3 = require("../middlewares/s3upload");
const deleteFromS3 = require("../middlewares/s3delete");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { encryptPayload, decryptPayload } = require("../utils/resetCrypto");

function isEmail(input) {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(input);
}

function isPhoneNumber(input) {
  // Check if it starts with + and contains only digits after that
  const phoneRegex = /^\+\d{1,3}\d{7,12}$/;
  return phoneRegex.test(input);
}

function fileNameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop());
  } catch {
    return null;
  }
}

function buildWholesaleInfo(row) {
  return {
    reference: `#WHL-${String(row.id).padStart(4, "0")}`,
    reviewStatus: row.approveStatus, // "To Review" | "Reject"
    submittedAt: row.createdAt,
    reviewedAt: row.approvedAt || null,
    fileName: fileNameFromUrl(row.brImg),
  };
}

exports.userLogin = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);

  try {
    console.log("Request body---", req.body);
    const validateSchema = await ValidateSchema.loginAdminSchema.validateAsync(
      req.body,
    );
    const { email, password } = validateSchema;

    let loginType;

    if (isEmail(email)) loginType = "email";
    else if (isPhoneNumber(email)) loginType = "phone";
    else {
      return res.status(400).json({
        status: false,
        message: "Invalid email or phone number format.",
      });
    }

    const accounts = await athDao.getBuyerTypesByIdentifier(email, loginType);

    if (!accounts.length) {
      return res.status(401).json({
        status: false,
        message: "User not found or invalid account type.",
      });
    }

    let buyerType = null;
    const sorted = [...accounts].sort((a, b) =>
      a.buyerType === b.buyerType ? 0 : a.buyerType === "Retail" ? -1 : 1,
    );

    for (const acc of sorted) {
      if (acc.password && bcrypt.compareSync(password, acc.password)) {
        buyerType = acc.buyerType;
        break;
      }
    }

    if (!buyerType) {
      const anyPassword = accounts.some((a) => a.password);
      return res.status(401).json({
        status: false,
        message: anyPassword
          ? "Incorrect password."
          : "Account found but no password is set. Please contact support to set up your password.",
      });
    }

    let user = null;

    // Determine login type and use appropriate DAO
    if (isEmail(email)) {
      console.log("Using email login...");
      user = await athDao.userLoginByEmail(email, buyerType);
    } else if (isPhoneNumber(email)) {
      console.log("Using phone login...");
      user = await athDao.userLoginByPhone(email, buyerType);
    } else {
      return res.status(400).json({
        status: false,
        message: "Invalid email or phone number format.",
      });
    }

    console.log(
      "Final user found:",
      user
        ? {
            id: user.id,
            email: user.email,
            phone: user.phoneCode
              ? `${user.phoneCode}${user.phoneNumber}`
              : "N/A",
            hasPassword: user.password !== null,
            passwordLength: user.password ? user.password.length : 0,
            isMarketPlaceUser: user.isMarketPlaceUser,
            firstTimeUser: user.firstTimeUser || 0,
            nearesCity: user.nearesCity || null,
          }
        : null,
    );

    if (!user) {
      return res.status(401).json({
        status: false,
        message: "User not found or invalid account type.",
      });
    }

    // Check if user has a password
    if (!user.password || user.password === null) {
      return res.status(401).json({
        status: false,
        message:
          "Account found but no password is set. Please contact support to set up your password.",
      });
    }

    // Check if user is authorized for marketplace
    // if (user.isMarketPlaceUser === 0) {
    //   return res.status(401).json({
    //     status: false,
    //     message: "This account is not authorized for marketplace access."
    //   });
    // }

    console.log("Verifying password...");
    console.log(
      "Password hash from DB:",
      user.password.substring(0, 20) + "...",
    );

    const verify_password = bcrypt.compareSync(password, user.password);
    console.log("Password verification result:", verify_password);

    if (!verify_password) {
      return res.status(401).json({
        status: false,
        message: "Incorrect password.",
      });
    }

    if (user.buyerType === "Wholesale") {
      const approval = await athDao.getLatestWholesaleApproval(user.id);

      if (approval && approval.approveStatus !== "Approve") {
        const rejected = approval.approveStatus === "Reject";
        return res.status(403).json({
          status: false,
          code: rejected ? "WHOLESALE_REJECTED" : "WHOLESALE_PENDING",
          message: rejected
            ? "Your wholesale verification was unsuccessful."
            : "Your wholesale account is pending verification.",
          data: buildWholesaleInfo(approval),
        });
      }
    }

    const expirationTime = Math.floor(Date.now() / 1000) + 5 * 60 * 60;

    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        buyerType: user.buyerType,
        cusId: user.cusId,
      },
      process.env.JWT_SECRET,
      { expiresIn: "5h" },
    );

    console.log("Token generated successfully");

    // Get cart information
    const package = await athDao.getCartPackageInfoDao(user.id);
    const items = await athDao.getCartAdditionalInfoDao(user.id);

    const userRow = await athDao.getUserCreditBalanceDao(user.id); // ← add this

    const cartObj = {
      price: parseFloat(package?.price || 0) + parseFloat(items?.price || 0),
      count: parseFloat(package?.count || 0) + parseFloat(items?.count || 0),
      creditBalance: Number(userRow?.creditBalance) || 0, // ← add this
    };

    console.log("Cart info:", cartObj);

    return res.status(200).json({
      success: true,
      message: "User login successful.",
      token: token,
      tokenExpiration: expirationTime,
      userData: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        buyerType: user.buyerType,
        image: user.image,
        nic: user.nic || null,
        isDashUser: user.isDashUser || 0,
        firstTimeUser: user.firstTimeUser || 0,
        isPswUpdateed: user.isPswUpdateed || 0,
        isMarketPlaceUser: user.isMarketPlaceUser || 0,
        nearesCity: user.nearesCity || null,
        cart: cartObj,
      },
    });
  } catch (err) {
    console.error("Error during login:", err);

    if (err.name === "ValidationError") {
      return res.status(400).json({
        status: false,
        message: "Invalid input data.",
        details: err.details,
      });
    }

    res.status(500).json({
      status: false,
      error: "An error occurred during login.",
    });
  }
};

exports.userSignup = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(`Signup endpoint hit: ${fullUrl}`);

  let brImgUrl = null;

  try {
    const user = await ValidateSchema.signupAdminSchema.validateAsync(req.body);
    const docType = user.docType || "NIC";
    const isWholesale = user.buyerType === "Wholesale";

    if (isWholesale && !req.file) {
      return res.status(400).json({
        status: false,
        message:
          "Business registration document is required for wholesale accounts.",
      });
    }

    const existingUser = await athDao.getUserByEmail(user.email);
    if (existingUser) {
      return res
        .status(400)
        .json({ status: false, message: "Email already in use." });
    }

    const nic = user.nicNumber.toUpperCase();

    const existingNic = await athDao.getUserByNic(nic, docType);
    if (existingNic) {
      return res.status(400).json({
        status: false,
        message:
          docType === "PASS"
            ? "This Passport ID is already registered."
            : "This NIC number is already registered.",
      });
    }

    const deletedUser = await athDao.getDeletedUserByNic(nic, docType);

    if (deletedUser && !user.restoreAccount) {
      return res.status(409).json({
        status: false,
        type: "restore_required",
        message:
          "A closed account exists for this ID. Please confirm that you want to continue with it.",
      });
    }

    const hashedPassword = bcrypt.hashSync(
      user.password,
      parseInt(process.env.SALT_ROUNDS),
    );

    // Upload BR to S3 only after all checks have passed
    if (isWholesale && req.file) {
      brImgUrl = await uploadFileToS3(
        req.file.buffer,
        req.file.originalname,
        "marketplaceusers/business-registration",
      );
    }

    // ---- Restore flow ----
    if (deletedUser && user.restoreAccount) {
      const restoreResult = await athDao.restoreDeletedUser(
        deletedUser.id,
        user,
        hashedPassword,
      );

      if (isWholesale && brImgUrl) {
        await athDao.addPendingWholesaleUser(deletedUser.id, brImgUrl);
      }

      return res.status(201).json({
        status: true,
        message: restoreResult.message,
        restored: true,
        data: restoreResult.data,
      });
    }

    // ---- Normal flow ----
    const lastId = await athDao.getMarketPlaceUserLastCusIdDao();
    let nextId;
    if (lastId === null || lastId === undefined) {
      nextId = "MAR-00001";
    } else {
      const numericPart = parseInt(lastId.split("-")[1], 10);
      nextId = `MAR-${(numericPart + 1).toString().padStart(5, "0")}`;
    }

    const signupResult = await athDao.signupUser(user, hashedPassword, nextId);

    if (signupResult.status) {
      if (isWholesale && brImgUrl) {
        await athDao.addPendingWholesaleUser(
          signupResult.data.userId,
          brImgUrl,
        );
      }

      return res.status(201).json({
        status: true,
        message: signupResult.message,
        restored: false,
        data: signupResult.data,
      });
    }

    if (brImgUrl) await deleteFromS3(brImgUrl).catch(() => {});
    console.error("Database signup issue:", signupResult);
    return res.status(500).json({
      status: false,
      message: signupResult.message || "Failed to sign up.",
    });
  } catch (err) {
    // Don't leave an orphaned file in S3 if anything failed
    if (brImgUrl) {
      try {
        await deleteFromS3(brImgUrl);
      } catch (e) {
        console.error("BR cleanup failed:", e.message);
      }
    }

    console.error("Error during signup:", err);

    if (err.isJoi) {
      return res.status(400).json({
        status: false,
        message: "Validation error.",
        details: err.details.map((d) => d.message),
      });
    }
    if (err.status === false) {
      return res.status(500).json({
        status: false,
        message: err.message || "Database error.",
        error: err.error || null,
      });
    }
    res.status(500).json({
      status: false,
      message: "An unexpected error occurred during signup.",
      error: err.message,
    });
  }
};

exports.resubmitWholesaleBr = async (req, res) => {
  let newBrUrl = null;

  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ status: false, message: "Email and password are required." });
    }
    if (!req.file) {
      return res
        .status(400)
        .json({
          status: false,
          message: "Business registration document is required.",
        });
    }

    let user = null;
    if (isEmail(email))
      user = await athDao.userLoginByEmail(email, "Wholesale");
    else if (isPhoneNumber(email))
      user = await athDao.userLoginByPhone(email, "Wholesale");

    if (
      !user ||
      !user.password ||
      !bcrypt.compareSync(password, user.password)
    ) {
      return res
        .status(401)
        .json({ status: false, message: "Invalid credentials." });
    }

    const latest = await athDao.getLatestWholesaleApproval(user.id);
    if (!latest || latest.approveStatus !== "Reject") {
      return res.status(409).json({
        status: false,
        message: "Your application is not awaiting resubmission.",
      });
    }

    const oldBrUrl = latest.brImg;

    // 1. Upload the new file
    newBrUrl = await uploadFileToS3(
      req.file.buffer,
      req.file.originalname,
      "marketplaceusers/business-registration",
    );

    // 2. Update the existing record in place
    const updated = await athDao.updateWholesaleBrById(
      latest.id,
      user.id,
      newBrUrl,
    );
    if (!updated.status) {
      await deleteFromS3(newBrUrl).catch(() => {});
      newBrUrl = null;
      return res.status(409).json({
        status: false,
        message: "Your application is not awaiting resubmission.",
      });
    }

    // DB now points at the new file, so don't let the catch block delete it
    const savedUrl = newBrUrl;
    newBrUrl = null;

    // 3. Delete the old file (best-effort, DB is already updated)
    if (oldBrUrl && oldBrUrl !== savedUrl) {
      try {
        await deleteFromS3(oldBrUrl);
      } catch (e) {
        console.error("Old BR cleanup failed:", e.message);
      }
    }

    const fresh = await athDao.getLatestWholesaleApproval(user.id);

    return res.status(200).json({
      status: true,
      message: "Documents resubmitted successfully.",
      data: buildWholesaleInfo(fresh),
    });
  } catch (err) {
    // Only runs for the new file if the DB update didn't complete
    if (newBrUrl) {
      try {
        await deleteFromS3(newBrUrl);
      } catch (e) {
        console.error("BR cleanup failed:", e.message);
      }
    }
    console.error("resubmitWholesaleBr error:", err);
    return res
      .status(500)
      .json({ status: false, message: "Failed to resubmit documents." });
  }
};

exports.verifyUserDetails = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(`User verification endpoint hit: ${fullUrl}`);

  try {
    const {
      email,
      phoneNumber,
      phoneCode,
      nicNumber,
      docType = "NIC",
    } = req.body;

    if (!email || !phoneNumber || !phoneCode || !nicNumber) {
      return res.status(400).json({
        status: false,
        message:
          "Email, phone number, phone code, and NIC number are required.",
      });
    }

    // Email already registered?
    const existingUserByEmail = await athDao.getUserByEmail(email);
    if (existingUserByEmail) {
      return res.status(409).json({
        status: false,
        message:
          "This email address is already registered. Please use a different email or try logging in.",
        type: "email_exists",
      });
    }

    // Phone already registered?
    const existingUserByPhone = await athDao.getUserByPhoneNumber(
      phoneNumber,
      phoneCode,
    );
    if (existingUserByPhone) {
      return res.status(409).json({
        status: false,
        message:
          "This phone number is already registered. Please use a different phone number or try logging in.",
        type: "phone_exists",
      });
    }

    const nic = nicNumber.toUpperCase();

    const activeUserByNic = await athDao.getUserByNic(nic, docType);
    if (activeUserByNic) {
      return res.status(409).json({
        status: false,
        message:
          docType === "PASS"
            ? "This Passport ID is already registered. Please use a different Passport ID or try logging in."
            : "This NIC is already registered. Please use a different NIC or try logging in.",
        type: "nic_exists",
      });
    }

    const deletedUser = await athDao.getDeletedUserByNic(nic, docType);
    if (deletedUser) {
      return res.status(200).json({
        status: true,
        message: "A previously closed account was found for this NIC.",
        deletedAccount: {
          pastOrders: Number(deletedUser.pastOrders) || 0,
          memberSince: deletedUser.memberSince,
          deletedOn: deletedUser.deletedOn,
        },
      });
    }

    return res.status(200).json({
      status: true,
      message:
        "Email, phone number, and NIC number are available for registration.",
      deletedAccount: null,
    });
  } catch (err) {
    console.error("Error during user verification:", err);

    if (err.isJoi) {
      return res.status(400).json({
        status: false,
        message: "Validation error.",
        details: err.details.map((detail) => detail.message),
      });
    }

    if (err.status === false) {
      return res.status(500).json({
        status: false,
        message: err.message || "Database error during verification.",
        error: err.error || null,
      });
    }

    res.status(500).json({
      status: false,
      message: "An unexpected error occurred during verification.",
      error: err.message,
    });
  }
};

// Google Authentication end-points
exports.googleAuth = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(`Google auth endpoint hit: ${fullUrl}`);

  try {
    // Validate the request body
    const validatedData = await ValidateSchema.googleAuthSchema.validateAsync(
      req.body,
    );

    // Verify the Google token
    const ticket = await googleClient.verifyIdToken({
      idToken: validatedData.token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    const googleId = payload.sub;

    // Check if the user already exists
    let user = await athDao.getUserByGoogleId(googleId);
    let isNewUser = false;

    if (!user) {
      // If user doesn't exist, create a new one
      isNewUser = true;
      const userData = {
        email: payload.email,
        firstName: payload.given_name || "",
        lastName: payload.family_name || "",
        googleId: googleId,
        imageUrl: payload.picture,
      };

      const createResult = await athDao.createGoogleUser(userData);

      if (!createResult.status) {
        return res.status(500).json({
          status: false,
          message: "Failed to create user account with Google",
        });
      }

      // Get the newly created user
      user = await athDao.getUserByGoogleId(googleId);
    }

    // Generate JWT token
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        buyerType: user.buyerType || "",
      },
      process.env.JWT_SECRET,
      { expiresIn: "5h" },
    );

    return res.status(200).json({
      success: true,
      message: isNewUser
        ? "User registered and logged in with Google"
        : "User logged in with Google",
      isNewUser,
      token,
      userData: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        buyerType: user.buyerType || "",
        image: user.image,
      },
    });
  } catch (error) {
    console.error("Error during Google authentication:", error);

    if (error.isJoi) {
      return res.status(400).json({
        status: false,
        message: "Validation error",
        details: error.details.map((detail) => detail.message),
      });
    }

    if (error.message === "Invalid token") {
      return res.status(401).json({
        status: false,
        message: "Invalid Google token",
      });
    }

    res.status(500).json({
      status: false,
      message: "An error occurred during Google authentication",
      error: error.message,
    });
  }
};

// old requiremet send reset link and reset password by email
// exports.forgotPassword = async (req, res) => {
//   const { email } = req.body;
//   console.log('email:', email);

//   // DEBUG: Log environment variables (remove in production)
//   console.log('Environment check:', {
//     EMAIL_USER: process.env.EMAIL_USER ? 'SET' : 'NOT SET',
//     EMAIL_PASS: process.env.EMAIL_PASS ? 'SET' : 'NOT SET',
//     EMAIL_HOST: process.env.EMAIL_HOST || 'NOT SET',
//     EMAIL_FROM: process.env.EMAIL_FROM || 'NOT SET'
//   });

//   try {
//     const user = await athDao.getUserByEmail(email);
//     if (!user) {
//       return res.status(200).json({
//         message: 'It Seems you do not have a account with us using this email !'
//       });
//     }

//     console.log('User found:', user);
//     const resetToken = await athDao.createPasswordResetToken(email);

//     const resetUrl = `${process.env.FRONTEND_URL}reset-password/${resetToken}`;
//     console.log('Reset URL:', resetUrl);

//     // Validate email credentials before attempting to send
//     if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
//       console.error('CRITICAL: Email credentials not configured');
//       console.error('EMAIL_USER:', process.env.EMAIL_USER ? 'exists' : 'missing');
//       console.error('EMAIL_PASS:', process.env.EMAIL_PASS ? 'exists' : 'missing');

//       return res.status(500).json({
//         error: 'Email service is not configured. Please contact support.',
//         debug: process.env.NODE_ENV === 'development' ? 'Missing EMAIL_USER or EMAIL_PASS' : undefined
//       });
//     }

//     const currentDate = new Date().toLocaleDateString();

//     // Check if logo file exists
//     const logoPath = path.join(__dirname, '..', 'assets', 'email-template-img.png');
//     console.log('------------------------', logoPath, '----------------');
//     // C:\Polygon Code Base\Market\MarketPlace-Web-API\assets\email-template-img.png

//     const logoExists = fs.existsSync(logoPath);

//     if (!logoExists) {
//       console.warn('Logo file not found at:', logoPath);
//     }

//     // Primary transporter configuration
//     const transporterConfig = {
//       host: process.env.EMAIL_HOST || 'smtp.gmail.com',
//       port: parseInt(process.env.EMAIL_PORT) || 587,
//       secure: false, // Use TLS
//       auth: {
//         user: process.env.EMAIL_USER,
//         pass: process.env.EMAIL_PASS,
//       },
//       tls: {
//         rejectUnauthorized: false
//       },
//       debug: process.env.NODE_ENV === 'development', // Enable debug in development
//       logger: process.env.NODE_ENV === 'development' // Enable logging in development
//     };

//     console.log('Creating transporter with config:', {
//       host: transporterConfig.host,
//       port: transporterConfig.port,
//       user: transporterConfig.auth.user,
//       secure: transporterConfig.secure
//     });

//     const transporter = nodemailer.createTransport(transporterConfig);

//     const mailOptions = {
//       from: {
//         name: 'Polygon',
//         address: process.env.EMAIL_FROM || process.env.EMAIL_USER
//       },
//       to: email,
//       subject: 'Polygon Password Reset Link',
//       text: `
// POLYGON PASSWORD RESET

// Hello from Polygon,

// You requested to reset your password. Please click the link below:

// ${resetUrl}

// If you didn't request this, you can safely ignore this email.

// Thank you,
// Polygon Team
// ${currentDate}

// ---
// This is a transactional email regarding your Polygon account.
//       `,
//       html: `
//       <!DOCTYPE html>
//       <html>
//       <head>
//         <meta charset="utf-8">
//         <meta name="viewport" content="width=device-width, initial-scale=1.0">
//         <title>Reset your password</title>
//       </head>
//       <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; background-color: #ffffff;">
//         <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #ffffff; margin: 0; padding: 20px 0;">
//           <tr>
//             <td align="center">
//               <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">

//                 <!-- Logo Section -->
//                 <tr>
//                   <td style="padding: 40px 40px 20px; text-align: center;">
//                     ${logoExists
//           ? `<img src="cid:logo" alt="Polygon" style="max-width: 200px; height: auto;" />`
//           : `<h2 style="color: #FF7F00; margin: 0;">Polygon</h2>`
//         }
//                   </td>
//                 </tr>

//                 <!-- Header -->
//                 <tr>
//                   <td style="padding: 0 40px 30px; text-align: center;">
//                     <h1 style="margin: 0; font-size: 24px; font-weight: 600; color: #02072C;">Reset your password</h1>
//                   </td>
//                 </tr>

//                 <!-- Divider -->
//                 <tr>
//                   <td style="padding: 0;">
//                     <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 0;" />
//                   </td>
//                 </tr>

//                 <!-- Content -->
//                 <tr>
//                   <td style="padding: 40px;">
//                     <p style="margin: 0 0 15px; font-size: 16px; color: #333; font-weight: 600;">Hello,</p>

//                     <p style="margin: 0 0 15px; font-size: 15px; color: #333;">We received a request to reset your password for your Polygon account. Click the button below to reset it:</p>

//                 <!-- Button -->
//                 <table width="100%" cellpadding="0" cellspacing="0">
//                   <tr>
//                     <td align="center" style="padding: 25px 0;">
//                       <a href="${resetUrl}" style="display: inline-block; background-color: #FF7F00; color: #ffffff; font-weight: 600; padding: 14px 50px; text-decoration: none; border-radius: 6px; font-size: 16px;">Reset my password</a>
//                     </td>
//                   </tr>
//                   </table>

//                   <p style="margin: 0 0 10px; font-size: 15px; color: #333;">If the button doesn't work, copy and paste the link into your browser :</p>

//                   <p style="margin: 0 0 30px; padding: 15px; background-color: #FAFAFA; border-radius: 4px;">
//                     <a href="${resetUrl}" style="color: #2196F3; font-size: 13px; word-break: break-all; text-decoration: none;">${resetUrl}</a>
//                   </p>

//                   <p style="margin: 0 0 5px; font-size: 15px; color: #333;">Thank you,</p>
//                   <p style="margin: 0; font-size: 15px; color: #333; font-weight: 600;">The Customer Support Team</p>
//                 </td>
//               </tr>

//               <!-- Footer -->
//               <tr>
//                 <td style="padding: 30px 40px; text-align: center; background-color: #fafafa; border-top: 1px solid #e0e0e0;">
//                   <p style="margin: 0 0 10px; font-size: 13px; color: #666;">© ${new Date().getFullYear()} Polygon Holdings Limited. All Rights Reserved.</p>
//                   <p style="margin: 0; font-size: 12px; color: #999;">Please note that this is an automated message.</p>
//                 </td>
//               </tr>

//               </table>
//             </td>
//           </tr>
//         </table>
//       </body>
//       </html>
//       `
//     };

//     // Only add attachment if logo exists
//     if (logoExists) {
//       mailOptions.attachments = [
//         {
//           filename: 'logo.png',
//           path: logoPath,
//           cid: 'logo'
//         }
//       ];
//     }

//     // Add essential headers
//     mailOptions.headers = {
//       'X-Auto-Response-Suppress': 'OOF, AutoReply',
//       'Precedence': 'bulk',
//       'X-Mailer': 'GoviMart Service (Node.js)',
//       'List-Unsubscribe': '<mailto:support@govimart.com?subject=unsubscribe>'
//     };

//     mailOptions.messageId = `<password-reset-${Date.now()}@govimart.com>`;
//     mailOptions.priority = 'high';

//     try {
//       console.log('Attempting to send email...');
//       const info = await transporter.sendMail(mailOptions);
//       console.log('Email sent successfully:', info.messageId);
//       console.log('Response:', info.response);

//       res.status(200).json({
//         message: 'Please check your emails, a password reset link has been sent.'
//       });
//     } catch (emailError) {
//       console.error('Primary email sending failed:', emailError.message);
//       console.error('Error code:', emailError.code);
//       console.error('Full error:', emailError);

//       // Try simplified Gmail configuration as fallback
//       try {
//         console.log('Attempting fallback Gmail transport...');

//         const simpleTransporter = nodemailer.createTransport({
//           service: 'gmail',
//           auth: {
//             user: process.env.EMAIL_USER,
//             pass: process.env.EMAIL_PASS,
//           },
//           debug: process.env.NODE_ENV === 'development',
//           logger: process.env.NODE_ENV === 'development'
//         });

//         const simpleMailOptions = {
//           from: `Polygon <${process.env.EMAIL_USER}>`,
//           to: email,
//           subject: 'Password Reset Link - Polygon',
//           text: `Click here to reset your password: ${resetUrl}`,
//           html: `
//             <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
//               <h2 style="color: #FF7F00;">Polygon Password Reset</h2>
//               <p>Hello,</p>
//               <p>You requested to reset your password. Click the button below to reset it:</p>
//               <p style="margin: 30px 0;">
//                 <a href="${resetUrl}" style="display: inline-block; background-color: #FF7F00; color: #ffffff; padding: 12px 30px; text-decoration: none; border-radius: 5px;">Reset Password</a>
//               </p>
//               <p>If the button doesn't work, copy and paste this link into your browser:</p>
//               <p style="word-break: break-all; color: #2196F3;">${resetUrl}</p>
//               <p>If you didn't request this, you can safely ignore this email.</p>
//               <p>Thank you,<br>Polygon Team</p>
//             </div>
//           `
//         };

//         const fallbackInfo = await simpleTransporter.sendMail(simpleMailOptions);
//         console.log('Fallback email sent successfully:', fallbackInfo.messageId);

//         res.status(200).json({
//           message: 'Please check your emails, a password reset link has been sent.'
//         });
//       } catch (fallbackError) {
//         console.error('Fallback email also failed:', fallbackError.message);
//         console.error('Fallback error code:', fallbackError.code);
//         console.error('Full fallback error:', fallbackError);

//         res.status(500).json({
//           error: 'Failed to send password reset email. Please try again later or contact support.',
//           debug: process.env.NODE_ENV === 'development' ? {
//             primaryError: emailError.message,
//             fallbackError: fallbackError.message
//           } : undefined
//         });
//       }
//     }
//   } catch (err) {
//     console.error('Password reset error:', err);
//     res.status(500).json({ error: 'An error occurred while processing the request.' });
//   }
// };

// Controller to validate reset token
// Validate Reset Token Controller

exports.forgotPassword = async (req, res) => {
  const { email } = req.body;
  console.log("email:", email);

  // DEBUG: Log environment variables (remove in production)
  console.log("Environment check:", {
    EMAIL_USER: process.env.EMAIL_USER ? "SET" : "NOT SET",
    EMAIL_PASS: process.env.EMAIL_PASS ? "SET" : "NOT SET",
    EMAIL_HOST: process.env.EMAIL_HOST || "NOT SET",
    EMAIL_FROM: process.env.EMAIL_FROM || "NOT SET",
  });

  try {
    const user = await athDao.getUserByEmail(email);
    if (!user) {
      return res.status(200).json({
        message:
          "It Seems you do not have a account with us using this email !",
      });
    }

    console.log("User found:", user);
    const resetOtp = await athDao.createPasswordResetToken(email);

    // Validate email credentials before attempting to send
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
      console.error("CRITICAL: Email credentials not configured");
      console.error(
        "EMAIL_USER:",
        process.env.EMAIL_USER ? "exists" : "missing",
      );
      console.error(
        "EMAIL_PASS:",
        process.env.EMAIL_PASS ? "exists" : "missing",
      );

      return res.status(500).json({
        error: "Email service is not configured. Please contact support.",
        debug:
          process.env.NODE_ENV === "development"
            ? "Missing EMAIL_USER or EMAIL_PASS"
            : undefined,
      });
    }

    const currentDate = new Date().toLocaleDateString();

    // Check if logo file exists
    const logoPath = path.join(
      __dirname,
      "..",
      "assets",
      "email-template-img.png",
    );
    console.log("------------------------", logoPath, "----------------");

    const logoExists = fs.existsSync(logoPath);

    if (!logoExists) {
      console.warn("Logo file not found at:", logoPath);
    }

    // Primary transporter configuration
    const transporterConfig = {
      host: process.env.EMAIL_HOST || "smtp.gmail.com",
      port: parseInt(process.env.EMAIL_PORT) || 587,
      secure: false, // Use TLS
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
      tls: {
        rejectUnauthorized: false,
      },
      debug: process.env.NODE_ENV === "development",
      logger: process.env.NODE_ENV === "development",
    };

    console.log("Creating transporter with config:", {
      host: transporterConfig.host,
      port: transporterConfig.port,
      user: transporterConfig.auth.user,
      secure: transporterConfig.secure,
    });

    const transporter = nodemailer.createTransport(transporterConfig);

    const mailOptions = {
      from: {
        name: "Polygon",
        address: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      },
      to: email,
      subject: "Polygon Password Reset OTP",
      text: `
POLYGON PASSWORD RESET

Hello from Polygon,

You requested to reset your password.

Your One-Time Password (OTP) is:

    ${resetOtp}

This OTP is valid for 3 minutes. Enter it on the password reset screen to continue.

If you did not request a password reset, please ignore this email — your account remains secure.

Thank you,
Polygon Team
${currentDate}

---
This is a transactional email regarding your Polygon account.
      `,
      html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Reset your password</title>
      </head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; background-color: #ffffff;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #ffffff; margin: 0; padding: 20px 0;">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
          
                <!-- Logo Section -->
                <tr>
                  <td style="padding: 40px 40px 20px; text-align: center;">
                    ${
                      logoExists
                        ? `<img src="cid:logo" alt="Polygon" style="max-width: 200px; height: auto;" />`
                        : `<h2 style="color: #FF7F00; margin: 0;">Polygon</h2>`
                    }
                  </td>
                </tr>
          
                <!-- Header -->
                <tr>
                  <td style="padding: 0 40px 30px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px; font-weight: 600; color: #02072C;">Reset your password</h1>
                  </td>
                </tr>
          
                <!-- Divider -->
                <tr>
                  <td style="padding: 0;">
                    <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 0;" />
                  </td>
                </tr>

                <!-- Body Content -->
                <tr>
                  <td style="padding: 30px 40px 10px;">
                    <p style="margin: 0 0 16px; font-size: 15px; color: #333;">Hello,</p>
                    <p style="margin: 0 0 16px; font-size: 15px; color: #333;">
                      We received a request to reset the password for your Polygon account.
                      Use the One-Time Password (OTP) below to continue:
                    </p>
                  </td>
                </tr>

                <!-- OTP Box -->
                <tr>
                  <td style="padding: 10px 40px 20px;" align="center">
                    <div style="display: inline-block; padding: 18px 40px; background-color: #F5F7FA; border: 1px dashed #FF7F00; border-radius: 8px; letter-spacing: 10px; font-size: 32px; font-weight: 700; color: #02072C; font-family: 'Courier New', monospace;">
                      ${resetOtp}
                    </div>
                  </td>
                </tr>

                <!-- Expiry + Note -->
                <tr>
                  <td style="padding: 0 40px 30px;">
                    <p style="margin: 0 0 16px; font-size: 14px; color: #555; text-align: center;">
                      This OTP is valid for <strong>3 minutes</strong>.
                    </p>
                    <p style="margin: 0; font-size: 13px; color: #777; text-align: center;">
                      If you did not request a password reset, please ignore this email — your account remains secure.
                    </p>
                  </td>
                </tr>
          
                <!-- Footer -->
                <tr>
                  <td style="padding: 30px 40px; text-align: center; background-color: #fafafa; border-top: 1px solid #e0e0e0;">
                    <p style="margin: 0 0 10px; font-size: 13px; color: #666;">© ${new Date().getFullYear()} Polygon Holdings Limited. All Rights Reserved.</p>
                    <p style="margin: 0; font-size: 12px; color: #999;">Please note that this is an automated message.</p>
                  </td>
                </tr>
          
              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
      `,
    };

    // Only add attachment if logo exists
    if (logoExists) {
      mailOptions.attachments = [
        {
          filename: "logo.png",
          path: logoPath,
          cid: "logo",
        },
      ];
    }

    // Add essential headers
    mailOptions.headers = {
      "X-Auto-Response-Suppress": "OOF, AutoReply",
      Precedence: "bulk",
      "X-Mailer": "GoviMart Service (Node.js)",
      "List-Unsubscribe": "<mailto:support@govimart.com?subject=unsubscribe>",
    };

    mailOptions.messageId = `<password-reset-${Date.now()}@govimart.com>`;
    mailOptions.priority = "high";

    try {
      console.log("Attempting to send email...");
      const info = await transporter.sendMail(mailOptions);
      console.log("Email sent successfully:", info.messageId);
      console.log("Response:", info.response);

      res.status(200).json({
        message: "Please check your email. A password reset OTP has been sent.",
      });
    } catch (emailError) {
      console.error("Primary email sending failed:", emailError.message);
      console.error("Error code:", emailError.code);
      console.error("Full error:", emailError);

      // Try simplified Gmail configuration as fallback
      try {
        console.log("Attempting fallback Gmail transport...");

        const simpleTransporter = nodemailer.createTransport({
          service: "gmail",
          auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS,
          },
          debug: process.env.NODE_ENV === "development",
          logger: process.env.NODE_ENV === "development",
        });

        const simpleMailOptions = {
          from: `Polygon <${process.env.EMAIL_USER}>`,
          to: email,
          subject: "Polygon Password Reset OTP",
          text: `
Your Polygon password reset OTP is: ${resetOtp}

This OTP is valid for 3 minutes. If you did not request a password reset, please ignore this email.
          `,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <h2 style="color: #FF7F00;">Polygon Password Reset</h2>
              <p>Hello,</p>
              <p>You requested to reset your password. Your One-Time Password (OTP) is:</p>
              <p style="margin: 24px 0; text-align: center;">
                <span style="display: inline-block; padding: 14px 32px; background-color: #F5F7FA; border: 1px dashed #FF7F00; border-radius: 8px; letter-spacing: 8px; font-size: 28px; font-weight: 700; color: #02072C; font-family: 'Courier New', monospace;">
                  ${resetOtp}
                </span>
              </p>
              <p>This OTP is valid for <strong>3 minutes</strong>.</p>
              <p>If you didn't request this, you can safely ignore this email.</p>
              <p>Thank you,<br>Polygon Team</p>
            </div>
          `,
        };

        const fallbackInfo =
          await simpleTransporter.sendMail(simpleMailOptions);
        console.log(
          "Fallback email sent successfully:",
          fallbackInfo.messageId,
        );

        res.status(200).json({
          message:
            "Please check your email. A password reset OTP has been sent.",
        });
      } catch (fallbackError) {
        console.error("Fallback email also failed:", fallbackError.message);
        console.error("Fallback error code:", fallbackError.code);
        console.error("Full fallback error:", fallbackError);

        res.status(500).json({
          error:
            "Failed to send password reset email. Please try again later or contact support.",
          debug:
            process.env.NODE_ENV === "development"
              ? {
                  primaryError: emailError.message,
                  fallbackError: fallbackError.message,
                }
              : undefined,
        });
      }
    }
  } catch (err) {
    console.error("Password reset error:", err);
    res
      .status(500)
      .json({ error: "An error occurred while processing the request." });
  }
};

// Controller to validate reset token
// Validate Reset Token Controller

exports.validateResetToken = async (req, res) => {
  try {
    const { token } = req.params;

    // Verify token using the DAO method
    const tokenData = await athDao.verifyResetToken(token);

    if (!tokenData) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid password reset link. Please request a new reset link.",
      });
    }

    res.status(200).json({
      success: true,
      message: "Token is valid",
      email: tokenData.email,
    });
  } catch (error) {
    console.error("Error in validateResetToken:", error);

    // Check if the error is specifically for expired token
    if (error.message === "EXPIRED_TOKEN") {
      return res.status(400).json({
        success: false,
        message:
          "Your password reset link has expired. Please request a new password reset link.",
      });
    }

    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

// Reset Password Controller
exports.resetPassword = async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    console.log("Reset password request:", req.body);

    if (!token || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields",
      });
    }

    // Get email from token
    const tokenData = await athDao.verifyResetToken(token);
    if (!tokenData) {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired token",
      });
    }

    const { email } = tokenData;
    console.log("Email from token:", email);

    // Proceed with password reset
    await athDao.resetPassword(token, newPassword);

    res.status(200).json({
      success: true,
      message: "Your password has been updated successfully.",
    });
  } catch (error) {
    console.error("Error in resetPassword:", error);

    // Check if the error is specifically for expired token
    if (error.message === "EXPIRED_TOKEN") {
      return res.status(400).json({
        success: false,
        message:
          "Your password reset link has expired. Please request a new password reset link.",
      });
    }

    res.status(500).json({
      success: false,
      message: error.message || "Server error",
    });
  }
};

exports.checkPhoneNumber = async (req, res) => {
  const { phoneNumber } = req.body;

  console.log("Checking phone number:", phoneNumber);

  if (!phoneNumber) {
    return res.status(400).json({ message: "Phone number is required" });
  }

  try {
    const user = await athDao.getUserByPhoneNumberAuth(phoneNumber);
    if (user) {
      const resetKey = encryptPayload(
        { purpose: "fp_reset", userId: user.id },
        15 * 60 * 1000,
      );
      return res.status(200).json({ exists: true, resetKey });
    } else {
      return res.status(404).json({ exists: false });
    }
  } catch (error) {
    console.error("Error checking phone number:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

exports.resetPasswordByPhone = async (req, res) => {
  const { resetKey, newPassword } = req.body;

  if (!resetKey || !newPassword) {
    return res
      .status(400)
      .json({
        status: false,
        message: "Reset key and new password are required",
      });
  }

  let data;
  try {
    data = decryptPayload(resetKey);
  } catch (e) {
    return res.status(400).json({
      status: false,
      message:
        e.message === "EXPIRED_TOKEN"
          ? "Your session has expired. Please start again."
          : "Invalid request",
    });
  }
  if (data.purpose !== "fp_reset") {
    return res.status(400).json({ status: false, message: "Invalid request" });
  }

  try {
    const result = await athDao.updatePasswordByUserId(
      data.userId,
      newPassword,
    );
    if (!result.status) return res.status(400).json(result);
    return res.status(200).json(result);
  } catch (error) {
    console.error("Error resetting password:", error.message);
    return res
      .status(500)
      .json({ status: false, message: "Internal Server Error" });
  }
};

exports.getprofile = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);

  try {
    const userId = req.user.userId;

    // Insert new user into the database
    const newUser = await athDao.getUserProfileDao(userId);
    const isAvalabaleChange = await athDao.checkDeleverOrders(userId);
    console.log("User profile retrieved:", isAvalabaleChange);


    res.status(200).json({
      status: true,

      data: newUser,
      isAvalabaleChange: isAvalabaleChange,
    });
  } catch (err) {
    console.error("Error during signup:", err);
    res.status(500).json({ error: "An error occurred during signup." });
  }
};

exports.updatePassword = async (req, res) => {
  const id = req.user.userId; // Correctly extract userId from JWT
  const { currentPassword, newPassword, confirmNewPassword } = req.body;

  if (newPassword !== confirmNewPassword) {
    return res.status(400).json({ message: "New passwords do not match" });
  }

  try {
    const result = await athDao.updatePasswordDao(
      id,
      currentPassword,
      newPassword,
    );
    res.status(200).json({ message: result });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

exports.editUserProfile = async (req, res) => {
  const userId = req.user.userId;

  try {
    console.log("Request Body for user details:", req.body);
    const validatedData =
      await ValidateSchema.editUserProfileSchema.validateAsync(req.body);

    const {
      title,
      firstName,
      lastName,
      email,
      phoneCode,
      phoneNumber,
      phoneCode2,
      phoneNumber2,
      companyName,
      companyPhoneCode,
      companyPhone,
      nic,
      nearesCity,
    } = validatedData;

    const existingUser = await athDao.getUserById(userId);
    if (!existingUser) {
      return res
        .status(404)
        .json({ status: false, message: "User not found." });
    }

    let newCity = existingUser.nearesCity;
    if (existingUser.buyerType !== "Wholesale" && nearesCity && nearesCity !== existingUser.nearesCity) {
      const hasDeliveredOrder = await athDao.checkDeleverOrders(userId);
      if (!hasDeliveredOrder) {
        return res.status(400).json({
          status: false,
          message: "You can change the city once an order is delivered.",
        });
      }
      newCity = nearesCity;
    }

    let newNic = existingUser.nic;
    if (existingUser.buyerType !== "Wholesale" && nic && nic !== existingUser.nic) {
      const isPassport = existingUser.docType === "PASS";
      const isValidNic = isPassport
        ? /^[A-Z0-9]{6,12}$/.test(nic)
        : /^(\d{9}V|\d{12})$/.test(nic);
      if (!isValidNic) {
        return res.status(400).json({
          status: false,
          message: isPassport
            ? "Passport ID must be 6-12 letters/numbers."
            : "NIC must be either 9 digits followed by V, or exactly 12 digits.",
        });
      }

      const nicOwner = await athDao.getUserByNic(nic);
      if (nicOwner && nicOwner.id !== userId) {
        return res
          .status(400)
          .json({ status: false, message: "NIC already exists." });
      }
      newNic = nic;
    }

    // Check email uniqueness
    if (email !== existingUser.email) {
      const emailExists = await athDao.checkEmailExists(email, userId);
      if (emailExists) {
        return res
          .status(400)
          .json({ status: false, message: "Email already exists." });
      }
    }

    // Check primary phone number uniqueness
    if (
      phoneNumber !== existingUser.phoneNumber ||
      phoneCode !== existingUser.phoneCode
    ) {
      const phoneExists = await athDao.checkPhoneExists(
        phoneCode,
        phoneNumber,
        userId,
      );
      if (phoneExists) {
        return res
          .status(400)
          .json({ status: false, message: "Phone number already exists." });
      }
    }

    // Check company phone number uniqueness (if provided)
    if (companyPhone && companyPhoneCode) {
      if (
        companyPhone !== existingUser.companyPhone ||
        companyPhoneCode !== existingUser.companyPhoneCode
      ) {
        const companyPhoneExists = await athDao.checkPhoneExists(
          companyPhoneCode,
          companyPhone,
          userId,
        );
        if (companyPhoneExists) {
          return res
            .status(400)
            .json({
              status: false,
              message: "Company phone number already exists.",
            });
        }
      }
    }

    // Check secondary phone number uniqueness (if provided)
    if (phoneNumber2 && phoneCode2) {
      if (
        phoneNumber2 !== existingUser.phoneNumber2 ||
        phoneCode2 !== existingUser.phoneCode2
      ) {
        const secondaryPhoneExists = await athDao.checkPhoneExists(
          phoneCode2,
          phoneNumber2,
          userId,
        );
        if (secondaryPhoneExists) {
          return res
            .status(400)
            .json({
              status: false,
              message: "Secondary phone number already exists.",
            });
        }
      }
    }

    // Handle profile picture upload
    let profilePictureUrl = existingUser.image;
    if (req.file) {
      if (profilePictureUrl) {
        await deleteFromS3(profilePictureUrl);
      }
      const fileBuffer = req.file.buffer;
      const fileName = req.file.originalname;
      profilePictureUrl = await uploadFileToS3(
        fileBuffer,
        fileName,
        "marketplaceusers/profile-images",
      );
    }

    // Prepare update data
    const updateData = {
      title,
      firstName,
      lastName,
      email,
      phoneCode,
      phoneNumber,
      image: profilePictureUrl,
      nic: newNic,
      nearesCity: newCity,
    };

    // Add company details if user is wholesale
    if (existingUser.buyerType === "Wholesale") {
      updateData.companyName = companyName || null;
      updateData.companyPhoneCode = companyPhoneCode || null;
      updateData.companyPhone = companyPhone || null;
      updateData.phoneCode2 = phoneCode2 || null;
      updateData.phoneNumber2 = phoneNumber2 || null;
    }

    const result = await athDao.editUserProfileDao(
      userId,
      updateData,
      existingUser.buyerType,
    );

    return res.status(200).json({
      status: true,
      message:
        result.affectedRows === 0
          ? "No changes made to profile."
          : "Profile updated successfully.",
      profilePicture: profilePictureUrl,
    });
  } catch (err) {
    console.error("Error updating profile:", err.message, err.stack);
    return res.status(500).json({
      status: false,
      message: err.message || "An error occurred while updating profile.",
    });
  }
};

exports.getBillingDetails = async (req, res) => {
  const userId = req.user.userId;

  try {
    const [details, isDelivered] = await Promise.all([
      athDao.getBillingDetails(userId),
      athDao.checkDeliveredOrder(userId),
    ]);

    res.status(200).json({
      status: true,
      data: {
        ...(details || {}),
        isDelivered,
      },
    });
  } catch (err) {
    console.error("Get Billing Details Error:", err);
    res
      .status(500)
      .json({ status: false, message: "Failed to retrieve billing details." });
  }
};

exports.getAllCitiesEP = async (req, res) => {
  try {
    const cities = await athDao.getAllCities();
    res.status(200).json({ status: true, data: cities });
  } catch (err) {
    console.error("Get All Cities Error:", err);
    res
      .status(500)
      .json({ status: false, message: "Failed to retrieve cities." });
  }
};

exports.saveOrUpdateBillingDetails = async (req, res) => {
  const userId = req.user.userId;

  try {
    const validatedDetails =
      await ValidateSchema.UserAddressItemsSchema.validateAsync(req.body);
    const addressId = validatedDetails.address?.id || null;

    const result = addressId
      ? await athDao.updateBillingDetails(userId, addressId, validatedDetails)
      : await athDao.addBillingDetails(userId, validatedDetails);

    res.status(200).json(result);
  } catch (err) {
    console.error("Save Billing Details Error:", err.message);
    if (err.message === "Phone number(s) already in use by another user") {
      return res.status(400).json({ status: false, message: err.message });
    }
    if (err.message === "Address not found") {
      return res.status(404).json({ status: false, message: err.message });
    }
    res
      .status(500)
      .json({ status: false, message: "Failed to save billing details." });
  }
};

exports.deleteBillingAddress = async (req, res) => {
  const userId = req.user.userId;
  const { addressId, buildingType } = req.params;

  try {
    const result = await athDao.deleteBillingAddress(
      userId,
      addressId,
      buildingType,
    );
    res.status(200).json(result);
  } catch (err) {
    console.error("Delete Billing Address Error:", err.message);
    if (err.message === "Address not found") {
      return res.status(404).json({ status: false, message: err.message });
    }
    if (
      err.message === "Invalid building type" ||
      err.message === "Address id and building type are required"
    ) {
      return res.status(400).json({ status: false, message: err.message });
    }
    res
      .status(500)
      .json({ status: false, message: "Failed to delete address." });
  }
};

exports.unsubscribeUser = async (req, res) => {
  const email = req.user.email; // assuming email is available from auth middleware
  const { action } = req.body;

  if (!["unsubscribe", "stay"].includes(action)) {
    return res.status(400).json({
      status: false,
      message: 'Invalid action. Must be "unsubscribe" or "stay".',
    });
  }

  try {
    const result = await athDao.unsubscribeUser(email, action);
    res.status(200).json(result);
  } catch (err) {
    console.error("Unsubscribe Error:", err);
    res.status(500).json({
      status: false,
      message: "Failed to update subscription preference.",
    });
  }
};

exports.submitComplaint = async (req, res) => {
  try {
    const { userId, cusId } = req.user;
    const { complaintCategoryId, complaint } = req.body;

    const imageUrls = req.body.imageUrls
      ? Array.isArray(req.body.imageUrls)
        ? req.body.imageUrls
        : [req.body.imageUrls]
      : [];

    console.log("Received imageUrls:", imageUrls);

    if (!userId || !complaintCategoryId || !complaint) {
      return res.status(400).json({
        status: false,
        message: "Missing required fields.",
      });
    }

    const lastId = await athDao.getComplainLastCusIdDao(cusId);
    let nextId;
    if (lastId) {
      const numericPart = lastId.substring(cusId.length);
      const nextNum = parseInt(numericPart) + 1;
      nextId = cusId + String(nextNum).padStart(numericPart.length, "0");
    } else {
      nextId = cusId + "001";
    }

    const result = await athDao.createComplaint(
      parseInt(userId),
      parseInt(complaintCategoryId),
      complaint,
      imageUrls,
      nextId,
    );

    return res.status(201).json({
      status: true,
      message: "Complaint submitted successfully.",
      complaintId: result.complainId,
    });
  } catch (error) {
    console.error("Submit complaint error:", error);
    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: "Failed to submit complaint.",
        error:
          process.env.NODE_ENV === "development"
            ? error.message
            : "Internal server error",
      });
    }
  }
};

exports.getComplaintsByUserId = async (req, res) => {
  try {
    const { userId } = req.params;

    if (!userId || isNaN(parseInt(userId))) {
      return res.status(400).json({
        status: false,
        message: "Invalid or missing userId.",
      });
    }

    const result = await athDao.getComplaintsByUserId(parseInt(userId));

    res.status(200).json(result);
  } catch (error) {
    console.error("Error in getComplaintsByUserId:", error);
    res.status(500).json({
      status: false,
      message: "Error retrieving complaints.",
      error: error.message || error,
    });
  }
};

exports.getCategoryEnglishByAppId = async (req, res) => {
  try {
    const appId = req.params.appId ? parseInt(req.params.appId) : 3;

    if (isNaN(appId)) {
      return res.status(400).json({
        status: false,
        message: "Invalid appId parameter.",
      });
    }

    const result = await athDao.getCategoryEnglishByAppId(appId);

    res.status(200).json(result);
  } catch (error) {
    console.error("Error in getCategoryEnglishByAppId:", error);
    res.status(500).json({
      status: false,
      message: "Error retrieving categories.",
      error: error.message || error,
    });
  }
};

exports.getCartInfo = async (req, res) => {
  try {
    const userId = req.user.userId;

    const packageInfo = await athDao.getCartPackageInfoDao(userId);
    const items = await athDao.getCartAdditionalInfoDao(userId);

    console.log("Fetching credit balance for userId:", userId);
    const userRow = await athDao.getUserCreditBalanceDao(userId);
    console.log("userRow result:", userRow); // ← add this
    console.log("creditBalance value:", userRow?.creditBalance);

    const cartObj = {
      price: (Number(packageInfo.price) || 0) + (Number(items.price) || 0),
      count: (Number(packageInfo.count) || 0) + (Number(items.count) || 0),
      creditBalance: Number(userRow?.creditBalance) || 0, // ← add
    };

    console.log("Cart info for userId", userId, ":", cartObj);

    res.status(200).json(cartObj);
  } catch (error) {
    console.error("Error in getCartInfo:", error);
    res
      .status(500)
      .json({
        status: false,
        message: "Error retrieving cart info.",
        error: error.message,
      });
  }
};

exports.getAllCities = async (req, res) => {
  try {
    const cities = await athDao.getAllCitiesDao();

    return res.status(200).json({
      status: true,
      data: cities,
    });
  } catch (err) {
    console.error("Error in getAllCities:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to fetch cities",
      error: err.message || err,
    });
  }
};

exports.searchCities = async (req, res) => {
  try {
    const { q } = req.query;

    if (!q || q.trim().length === 0) {
      return res.status(400).json({
        status: false,
        message: "Search term is required",
      });
    }

    const searchTerm = q.trim();

    if (searchTerm.length < 1) {
      return res.status(200).json({
        status: true,
        data: [],
      });
    }

    const cities = await athDao.searchCitiesDao(searchTerm);

    return res.status(200).json({
      status: true,
      data: cities,
    });
  } catch (err) {
    console.error("Error in searchCities:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to search cities",
      error: err.message || err,
    });
  }
};

exports.checkCityAvailability = async (req, res) => {
  try {
    const { cityId } = req.params;

    if (!cityId || isNaN(parseInt(cityId))) {
      return res.status(400).json({
        status: false,
        message: "Valid city ID is required",
      });
    }

    const cityData = await athDao.checkCityAvailabilityDao(parseInt(cityId));

    if (!cityData) {
      return res.status(404).json({
        status: false,
        message: "City not found",
      });
    }

    return res.status(200).json({
      status: true,
      data: {
        id: cityData.id,
        city: cityData.city,
        district: cityData.district,
        province: cityData.province,
        isAvailable: cityData.isAvailable === 1,
      },
    });
  } catch (err) {
    console.error("Error in checkCityAvailability:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to check city availability",
      error: err.message || err,
    });
  }
};

exports.sendOTPEmail = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(`sendOTPEmail endpoint hit: ${fullUrl}`);

  try {
    const {
      email,
      phoneNumber,
      phoneCode,
      isUpdate,
      isEmailChange,
      // Optional, used only in the update flows to show the "Existing ..." line
      existingEmail,
      existingPhoneCode,
      existingPhoneNumber,
    } = req.body;

    const isUpdateFlow = isUpdate === true || isUpdate === "true";
    // Only meaningful in the update flow: `email` is the NEW address being verified
    const isEmailChangeFlow =
      isUpdateFlow && (isEmailChange === true || isEmailChange === "true");

    if (!email || !phoneNumber || !phoneCode) {
      return res.status(400).json({
        status: false,
        message: "email, phoneNumber and phoneCode are required.",
      });
    }

    // ── 1. Generate OTP & referenceId ────────────────────────────────────────
    const otp = Math.floor(10000 + Math.random() * 90000).toString(); // 5-digit
    const referenceId = uuidv4();
    const expiresAt = new Date(Date.now() + 4 * 60 * 1000); // 4 minutes

    // ── 2. Persist OTP in DB (keyed to the address the code is sent to) ──────
    await athDao.saveEmailOtp(referenceId, email, otp, expiresAt);

    // ── 3. Build & send email ─────────────────────────────────────────────────
    const logoPath = path.join(
      __dirname,
      "..",
      "assets",
      "email-template-img.png",
    );
    const logoExists = fs.existsSync(logoPath);

    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
      console.error("Email credentials not configured");
      return res.status(500).json({
        status: false,
        message: "Email service is not configured. Please contact support.",
      });
    }

    const transporter = nodemailer.createTransport({
      host: process.env.EMAIL_HOST || "smtp.gmail.com",
      port: parseInt(process.env.EMAIL_PORT) || 587,
      secure: false,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
      tls: { rejectUnauthorized: false },
    });

    const escapeHtml = (str) =>
      String(str).replace(
        /[&<>"']/g,
        (c) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[c],
      );

    // ── Template content per flow ────────────────────────────────────────────
    // `lines` = the tight block of text above the OTP box (update flows only)
    let content;
    if (isEmailChangeFlow) {
      const lines = [
        "We received a request to change the email address on your Polygon account.",
      ];
      if (existingEmail) {
        lines.push(`Existing email address: ${escapeHtml(existingEmail)}`);
      }
      lines.push(`New email address: ${escapeHtml(email)}`);
      lines.push(
        "To confirm this change, please use the following One-Time Password (OTP):",
      );

      content = {
        subject: "Verify Your New Email Address - Polygon",
        heading: "Verify Your New Email Address",
        lines,
        action:
          "Enter this OTP on the verification page to confirm this change.",
        ignore:
          "If you did not request this, please ignore this email or contact our support team. Your account will not be changed.",
        text: `Your Polygon new email verification OTP is: ${otp}\nThis code is valid for 4 minutes.`,
      };
    } else if (isUpdateFlow) {
      const lines = [
        "We received a request to change the mobile number on your Polygon account.",
      ];
      if (existingPhoneNumber) {
        lines.push(
          `Existing mobile number: ${escapeHtml(existingPhoneCode || "")} ${escapeHtml(existingPhoneNumber)}`
            .replace(/\s+/g, " ")
            .trim(),
        );
      }
      lines.push(
        `New mobile number: ${escapeHtml(phoneCode)} ${escapeHtml(phoneNumber)}`,
      );
      lines.push(
        "To confirm this change, please use the following One-Time Password (OTP):",
      );

      content = {
        subject: "Verify Your New Mobile Number - Polygon",
        heading: "Verify Your New Mobile Number",
        lines,
        action:
          "Enter this OTP on the verification page to confirm this change.",
        ignore:
          "If you did not request this, please ignore this email or contact our support team. Your account will not be changed.",
        text: `Your Polygon mobile number update OTP is: ${otp}\nThis code is valid for 4 minutes.`,
      };
    } else {
      // Registration: unchanged
      content = {
        subject: "Complete Your Polygon Registration",
        heading: "Complete Your Polygon Registration",
        intro: "Thank you for registering for Polygon.",
        detail: "",
        instruction:
          "To verify your email address and complete your registration, please use the following One-Time Password (OTP):",
        action:
          "Enter this OTP on the verification page to activate your account.",
        ignore:
          "If you did not request this, please ignore this email or contact our support team.",
        text: `Your Polygon OTP is: ${otp}\nThis code is valid for 4 minutes.`,
      };
    }

    // ── HTML: registration (original layout, unchanged) ──────────────────────
    const buildRegistrationHtml = () => `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>${content.heading}</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;
                      margin: 0; padding: 0; background-color: #f4f4f4;">

            <table width="100%" cellpadding="0" cellspacing="0"
                  style="background-color: #f4f4f4; padding: 30px 0;">
              <tr>
                <td align="center">
                  <table width="100%" cellpadding="0" cellspacing="0"
                        style="max-width: 600px; background-color: #ffffff;
                                border-radius: 8px; overflow: hidden;
                                box-shadow: 0 2px 8px rgba(0,0,0,0.08);">

                    <!-- ── Logo / Header ── -->
                    <tr>
                      <td style="padding: 30px 40px 20px; text-align: center;">
                        ${
                          logoExists
                            ? `<img src="cid:polygon_logo" alt="Polygon"
                                    style="max-width: 180px; height: auto;" />`
                            : `<h2 style="margin:0; color:#FF7F00;">Polygon</h2>`
                        }
                      </td>
                    </tr>

                    <!-- ── Sub-header ── -->
                    <tr>
                      <td style="padding: 20px 40px 0; text-align: center;">
                        <h2 style="margin: 0; font-size: 20px; font-weight: 600;
                                  color: #02072C;">
                          ${content.heading}
                        </h2>
                      </td>
                    </tr>

                    <!-- ── Divider ── -->
                    <tr>
                      <td style="padding: 16px 40px 0;">
                        <hr style="border: none; border-top: 1px solid #E8E6F6D6; margin: 0;" />
                      </td>
                    </tr>

                    <!-- ── Body ── -->
                    <tr>
                      <td style="padding: 30px 40px;">

                        <p style="margin: 0 0 12px; font-size: 15px; font-weight: 600;
                                  color: #02072C;">Hello,</p>

                        <p style="margin: 0 0 12px; font-size: 14px; color: #02072C;">
                          ${content.intro}
                        </p>
                        ${
                          content.detail
                            ? `<p style="margin: 0 0 12px; font-size: 14px; color: #02072C;">
                          ${content.detail}
                        </p>`
                            : ""
                        }
                        <p style="margin: 0 0 20px; font-size: 14px; color: #02072C;">
                          ${content.instruction}
                        </p>

                        <!-- ── OTP box ── -->
                        <table width="100%" cellpadding="0" cellspacing="0" style="margin: 4px 0 24px;">
                          <tr>
                            <td align="center" style="background-color: #FFE4DC;
                                          border-radius: 10px; padding: 10px 0;
                                          font-size: 20px; font-weight: 700;
                                          letter-spacing: 6px; color: #02072C;">
                                ${otp}
                            </td>
                          </tr>
                        </table>

                        <p style="margin: 0 0 8px; font-size: 14px; color: #02072C;">
                          This code is valid for 4 minutes.
                          Please do not share this code with anyone for security reasons.
                        </p>
                        <p style="margin: 0 0 8px; font-size: 14px; color: #02072C;">
                          ${content.action}
                        </p>
                        <p style="margin: 0 0 0; font-size: 14px; color: #02072C;">
                          ${content.ignore}
                        </p>

                        <p style="margin: 24px 0 4px; font-size: 14px; color: #333;">
                          Thank you,
                        </p>
                        <p style="margin: 0; font-size: 14px; font-weight: 700;
                                  color: #333;">
                          Polygon Team
                        </p>
                      </td>
                    </tr>

                    <!-- ── Footer ── -->
                    <tr>
                      <td style="padding: 20px 40px; text-align: center;
                                background-color: #fafafa;
                                border-top: 1px solid #e0e0e0;">
                        <p style="margin: 0 0 6px; font-size: 12px; color: #666;">
                          @ ${new Date().getFullYear()} Polygon Holdings Private Limited.
                          All Rights Reserved.
                        </p>
                        <p style="margin: 0; font-size: 11px; color: #999;">
                          Please note that this is an automated message.
                        </p>
                      </td>
                    </tr>

                  </table>
                </td>
              </tr>
            </table>

          </body>
          </html>
      `;

    // ── HTML: update flows (mobile number / email change) ────────────────────
    const buildChangeHtml = () => `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>${content.heading}</title>
          </head>
          <body style="font-family: Roboto, Arial, Helvetica, sans-serif; color: #02072C;
                      margin: 0; padding: 0; background-color: #FAFAFA;">

            <table width="100%" cellpadding="0" cellspacing="0"
                  style="background-color: #FAFAFA; padding: 24px 12px;">
              <tr>
                <td align="center">

                  <!-- ── Card ── -->
                  <table width="100%" cellpadding="0" cellspacing="0"
                        style="max-width: 610px; background-color: #FFFFFF;
                                border: 1px solid #E8E6F6; border-radius: 10px;
                                border-collapse: separate; overflow: hidden;">

                    <!-- Logo -->
                    <tr>
                      <td style="padding: 36px 40px 0; text-align: center;">
                        ${
                          logoExists
                            ? `<img src="cid:polygon_logo" alt="Polygon"
                                    style="max-width: 130px; height: auto;" />`
                            : `<h2 style="margin:0; color:#FF7F00;">Polygon</h2>`
                        }
                      </td>
                    </tr>

                    <!-- Heading -->
                    <tr>
                      <td style="padding: 48px 40px 28px; text-align: center;">
                        <h2 style="margin: 0; font-size: 20px; font-weight: 600;
                                  color: #02072C;">
                          ${content.heading}
                        </h2>
                      </td>
                    </tr>

                    <!-- Full-width divider -->
                    <tr>
                      <td style="height: 1px; line-height: 1px; font-size: 1px;
                                background-color: #E8E6F6;">&nbsp;</td>
                    </tr>

                    <!-- Body -->
                    <tr>
                      <td style="padding: 36px 50px 40px;">

                        <p style="margin: 0 0 8px; font-size: 15px; font-weight: 600;
                                  line-height: 28px; color: #02072C;">Hello,</p>

                        <p style="margin: 0 0 6px; font-size: 15px; line-height: 28px;
                                  color: #02072C;">
                          ${content.lines.join("<br>")}
                        </p>

                        <!-- OTP box -->
                        <table width="100%" cellpadding="0" cellspacing="0" style="margin: 6px 0 14px;">
                          <tr>
                            <td align="center" style="background-color: #FFE4DC;
                                          border-radius: 10px; padding: 12px 0;
                                          font-size: 16px; font-weight: 700;
                                          letter-spacing: 1px; color: #02072C;">
                              ${otp}
                            </td>
                          </tr>
                        </table>

                        <p style="margin: 0; font-size: 15px; line-height: 28px;
                                  color: #02072C;">
                          This code is valid for 4 minutes. Please do not share this code with anyone for security reasons.<br>
                          ${content.action}<br>
                          ${content.ignore}
                        </p>

                        <p style="margin: 24px 0 0; font-size: 15px; line-height: 26px;
                                  color: #02072C;">
                          Thank you,
                        </p>
                        <p style="margin: 0; font-size: 15px; line-height: 26px;
                                  font-weight: 700; color: #02072C;">
                          Polygon Team
                        </p>
                      </td>
                    </tr>
                  </table>

                  <!-- ── Footer (outside the card) ── -->
                  <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 610px;">
                    <tr>
                      <td style="padding: 28px 20px 0; text-align: center;">
                        <p style="margin: 0 0 10px; font-size: 14px; color: #676767;">
                          @ ${new Date().getFullYear()} Polygon Holdings Private Limited.
                          All Rights Reserved.
                        </p>
                        <p style="margin: 0; font-size: 13px; color: #A0A0A0;">
                          Please note that this is an automated message.
                        </p>
                      </td>
                    </tr>
                  </table>

                </td>
              </tr>
            </table>

          </body>
          </html>
      `;

    const mailOptions = {
      from: {
        name: "Polygon",
        address: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      },
      to: email, // new email when isEmailChange, otherwise the account email
      subject: content.subject,
      html: isUpdateFlow ? buildChangeHtml() : buildRegistrationHtml(),
      text: content.text,
    };

    if (logoExists) {
      mailOptions.attachments = [
        {
          filename: "polygon-logo.png",
          path: logoPath,
          cid: "polygon_logo",
        },
      ];
    }

    await transporter.sendMail(mailOptions);
    console.log(
      `OTP email sent to ${email} (${isEmailChangeFlow ? "email-change" : isUpdateFlow ? "update" : "registration"} flow)`,
    );

    return res.status(200).json({
      status: true,
      referenceId,
      expiresIn: 240,
      expiresAt: expiresAt.toISOString(),
      message: "OTP sent to email successfully.",
    });
  } catch (err) {
    console.error("sendOTPEmail error:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to send OTP email. Please try again.",
      error: process.env.NODE_ENV === "development" ? err.message : undefined,
    });
  }
};

exports.verifyOTPEmail = async (req, res) => {
  try {
    const { code, referenceId } = req.body;

    if (!code || !referenceId) {
      return res
        .status(400)
        .json({
          statusCode: "1001",
          message: "code and referenceId are required.",
        });
    }

    const record = await athDao.getEmailOtp(referenceId);

    if (!record) {
      // referenceId not found → invalid
      return res
        .status(200)
        .json({ statusCode: "1001", message: "Invalid OTP." });
    }

    if (new Date() > new Date(record.expiresAt)) {
      // Expired
      await athDao.deleteEmailOtp(referenceId);
      return res
        .status(200)
        .json({ statusCode: "1002", message: "OTP has expired." });
    }

    if (record.otp !== code) {
      return res
        .status(200)
        .json({ statusCode: "1001", message: "Incorrect OTP." });
    }

    // ✅ Valid — delete so it can't be reused
    await athDao.deleteEmailOtp(referenceId);
    return res
      .status(200)
      .json({ statusCode: "1000", message: "OTP verified successfully." });
  } catch (err) {
    console.error("verifyOTPEmail error:", err);
    return res
      .status(500)
      .json({ statusCode: "9999", message: "Server error." });
  }
};

exports.updateCreditBalance = async (req, res) => {
  try {
    const { id, creditBalance } = req.body;

    if (!id) {
      return res.status(400).json({
        status: false,
        message: "User id is required",
      });
    }

    if (creditBalance === undefined || creditBalance === null) {
      return res.status(400).json({
        status: false,
        message: "creditBalance is required",
      });
    }

    const result = await athDao.updateCreditBalanceDao(id, creditBalance);

    return res.status(200).json({
      status: true,
      message: "Credit balance updated successfully",
      data: result,
    });
  } catch (err) {
    console.error("Error in updateCreditBalance:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to update credit balance",
      error: err.message || err,
    });
  }
};

exports.updatePasswordByNic = async (req, res) => {
  try {
    const { nicNumber, password } =
      await ValidateSchema.updatePasswordByNicSchema.validateAsync(req.body);

    const existingUser = await athDao.getUserByNic(nicNumber);

    if (!existingUser) {
      return res.status(404).json({
        status: false,
        message:
          "This NIC/Passport ID is not registered. Please check the NIC/Passport ID  and try again",
      });
    }

    const hashedPassword = bcrypt.hashSync(password, 10);

    await athDao.updatePasswordByNic(nicNumber, hashedPassword);

    return res.status(200).json({
      status: true,
      message: "Password updated successfully.",
    });
  } catch (err) {
    console.error("Error updating password by NIC:", err);

    if (err.isJoi) {
      return res.status(400).json({
        status: false,
        message: "Validation error.",
        details: err.details.map((detail) => detail.message),
      });
    }

    return res.status(500).json({
      status: false,
      error: "An error occurred while updating the password.",
    });
  }
};

exports.getDeleteAccountEligibility = async (req, res) => {
  try {
    const userId = req.user.userId;
    const data = await athDao.getDeleteAccountEligibilityDao(userId);
    return res.status(200).json({ status: true, data });
  } catch (err) {
    console.error("getDeleteAccountEligibility error:", err);
    if (err.code === "USER_NOT_FOUND") {
      return res.status(404).json({ status: false, message: err.message });
    }
    return res
      .status(500)
      .json({ status: false, message: "Failed to check account status." });
  }
};

exports.deleteAccount = async (req, res) => {
  try {
    const userId = req.user.userId;

    const { imageUrl } = await athDao.deleteAccountDao(userId);

    // Best-effort S3 cleanup (account is already deleted at this point)
    if (imageUrl) {
      try {
        await deleteFromS3(imageUrl);
      } catch (s3Err) {
        console.error("Profile image S3 delete failed:", s3Err.message);
      }
    }

    return res
      .status(200)
      .json({ status: true, message: "Your account has been deleted." });
  } catch (err) {
    console.error("deleteAccount error:", err);
    if (err.code === "PENDING_ORDERS" || err.code === "NEGATIVE_CREDIT") {
      return res.status(409).json({
        status: false,
        code: err.code,
        message: err.message,
      });
    }
    if (err.code === "USER_NOT_FOUND") {
      return res.status(404).json({ status: false, message: err.message });
    }
    return res
      .status(500)
      .json({ status: false, message: "Failed to delete account." });
  }
};

// authController.js
exports.verifyResetEmailOtp = async (req, res) => {
  const { email, otp } = req.body;

  if (!email || !otp) {
    return res
      .status(400)
      .json({ statusCode: "1001", message: "Email and OTP are required." });
  }

  try {
    const user = await athDao.getUserByEmail(email);
    if (!user) {
      return res
        .status(200)
        .json({ statusCode: "1001", message: "Invalid OTP." });
    }

    const tokenRow = await athDao.getResetTokenByUserId(user.id);
    if (!tokenRow) {
      return res
        .status(200)
        .json({
          statusCode: "1002",
          message: "OTP not found. Please request a new one.",
        });
    }

    if (new Date(tokenRow.resetPasswordExpires).getTime() < Date.now()) {
      return res
        .status(200)
        .json({
          statusCode: "1003",
          message: "OTP has expired. Please request a new one.",
        });
    }

    const hashedInput = crypto.createHash("sha256").update(otp).digest("hex");
    if (hashedInput !== tokenRow.resetPasswordToken) {
      return res
        .status(200)
        .json({ statusCode: "1001", message: "Invalid OTP." });
    }

    // Verified — clear the token so it can't be reused
    await athDao.deleteResetTokenByUserId(user.id);

    const resetKey = encryptPayload(
      { purpose: "fp_reset", userId: user.id },
      10 * 60 * 1000,
    );
    return res.status(200).json({
      statusCode: "1000",
      message: "OTP verified successfully.",
      resetKey,
    });

    return res
      .status(200)
      .json({ statusCode: "1000", message: "OTP verified successfully." });
  } catch (err) {
    console.error("verifyResetOtp error:", err);
    return res
      .status(500)
      .json({ statusCode: "9999", message: "Something went wrong." });
  }
};
