const ProductDao = require("../dao/Product-dao");
const ProductValidate = require("../validations/product-validation");
const jwt = require("jsonwebtoken");
const { getScheduleWindow, addDays, SEASONAL_END_BUFFER_DAYS } = require("../utils/sheduleGenarator");

exports.getAllProduct = async (req, res) => {
  const { search } = req.query;
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl, 'search:', search);

  try {
    const productData = await ProductDao.getAllProductDao(search);
    if (productData.length === 0) {
      return res.json({
        status: false,
        message: search ? `No packages found matching "${search}"` : "No product found",
        product: [],
      });
    }
    res.status(200).json({
      status: true,
      message: "Product found.",
      product: productData,
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during retrieval." });
  }
};

exports.getProductsByCategory = async (req, res) => {
  const { category, search } = req.query;

  if (!category && (!search || search.trim() === '')) {
    return res.status(400).json({
      status: false,
      message: "Category parameter is required when no search term is provided",
    });
  }

  let userId = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      userId = decoded.id || decoded.userId || null;
    } catch (err) {
      userId = null;
    }
  }

  try {
    const products = await ProductDao.getProductsByCategoryDao(category, search, userId);

    if (products.length === 0) {
      return res.json({
        status: false,
        message: search
          ? `No products found matching "${search}"`
          : "No products found for this category",
        products: [],
      });
    }

    res.status(200).json({
      status: true,
      message: "Products found.",
      products: products,
    });
  } catch (err) {
    console.error("Error fetching products by category:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while fetching products.",
    });
  }
};

exports.getPackageDetails = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);

  try {
    const { packageId } =
      await ProductValidate.packageDetailsSchema.validateAsync(req.params);

    console.log('pkg Id', packageId)

    // const {packageId} = req.params
    // const packageIdNum = parseInt(packageId, 10);
    // console.log(packageIdNum);

    const packageItemData = await ProductDao.getAllPackageItemsDao(packageId);
    if (packageItemData.length === 0) {
      return res.json({
        status: false,
        message: "No package data found",
        product: [],
      });
    }
    // console.log(packageItemData);

    res.status(200).json({
      status: true,
      message: "Product found.",
      packageItems: packageItemData,
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during signup." });
  }
};

exports.packageAddToCart = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);

  try {
    const { userId, buyerType } = req.user;
    const { id, qty = 1 } = req.body;

    const packageId = id;
    const addQty = Number(qty);

    // Reject missing ids, non-integers, zero and negative quantities
    if (!packageId || !Number.isInteger(addQty) || addQty < 1) {
      return res.status(400).json({
        status: false,
        message: "Invalid package or quantity",
      });
    }

    // Returns the cart id (existing or newly created)
    const cartId = await ProductDao.getOrCreateCartDao(userId, buyerType);

    if (!cartId) {
      return res.status(500).json({
        status: false,
        message: "Failed to create cart",
      });
    }

    // Check if package is already in cart
    const existingPackage = await ProductDao.checkPackageInCartDao(cartId, packageId);

    if (existingPackage.length > 0) {
      const newQty = (Number(existingPackage[0].qty) || 0) + addQty;
      const updateResult = await ProductDao.updatePackageQtyInCartDao(cartId, packageId, newQty);

      if (updateResult.affectedRows === 0) {
        return res.status(500).json({
          status: false,
          message: "Failed to update package quantity in cart",
        });
      }

      return res.status(200).json({
        status: true,
        message: "Package quantity updated in cart successfully",
        data: { cartId, packageId, qty: newQty },
      });
    }

    const result = await ProductDao.addPackageToCartDao(cartId, packageId, addQty);

    if (result.affectedRows === 0) {
      return res.status(500).json({
        status: false,
        message: "Failed to add package to cart",
      });
    }

    return res.status(201).json({
      status: true,
      message: "Package added to cart successfully",
      data: { cartId, packageId, qty: addQty },
    });
  } catch (err) {
    console.error("Error adding package to cart:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while adding package to cart",
      details: err.message,
    });
  }
};

exports.packageDecrementFromCart = async (req, res) => {
  try {
    const { userId } = req.user;
    const { id: packageId } = req.body;

    if (!packageId) {
      return res.status(400).json({ status: false, message: "Package id is required" });
    }

    const carts = await ProductDao.getUserCartIdDao(userId);
    const cartId = carts[0]?.id;
    if (!cartId) {
      return res.status(404).json({ status: false, message: "Cart not found" });
    }

    const rows = await ProductDao.getCartPackageDao(cartId, packageId);
    if (rows.length === 0) {
      return res.status(404).json({ status: false, message: "Package not in cart" });
    }

    const currentQty = Number(rows[0].qty) || 0;
    if (currentQty <= 1) {
      // matches your UI: the minus is greyed out at 1, removal goes through the trash icon
      return res.status(400).json({
        status: false,
        message: "Minimum quantity is 1. Remove the package instead.",
      });
    }

    await ProductDao.decrementCartPackageQtyDao(cartId, packageId);

    return res.status(200).json({
      status: true,
      message: "Package quantity decreased",
      data: { cartId, packageId, qty: currentQty - 1 },
    });
  } catch (err) {
    console.error("Error decreasing package qty:", err);
    return res.status(500).json({ status: false, message: "Failed to update package quantity" });
  }
};
exports.productAddToCart = async (req, res) => {
  try {
    const { userId, buyerType } = req.user;
    const productData = req.body;

    if (!productData.mpItemId || !productData.quantity || !productData.quantityType) {
      return res.status(400).json({
        status: false,
        message: "Product ID, quantity, and unit are required",
      });
    }

    const cartId = await ProductDao.getOrCreateCartDao(userId, buyerType);

    const existingProduct = await ProductDao.checkProductInCartDao(cartId, productData.mpItemId);

    if (existingProduct.length > 0) {
      const updateResult = await ProductDao.updateProductQtyInCartDao(
        cartId, productData.mpItemId, productData.quantity
      );
      if (updateResult.affectedRows === 0) {
        return res.status(500).json({ status: false, message: "Failed to update product in cart" });
      }
      return res.status(200).json({
        status: true,
        message: "Product quantity updated in cart successfully",
        data: { cartId, productId: productData.mpItemId, quantity: productData.quantity, unit: productData.quantityType },
      });
    }

    const addProductResult = await ProductDao.addProductToCartDao(
      cartId, productData.mpItemId, productData.quantity, productData.quantityType
    );
    if (addProductResult.affectedRows === 0) {
      return res.status(500).json({ status: false, message: "Failed to add product to cart" });
    }
    return res.status(201).json({
      status: true,
      message: "Product added to cart successfully",
      data: { cartId, productId: productData.mpItemId, quantity: productData.quantity, unit: productData.quantityType },
    });
  } catch (err) {
    console.error("Error adding product to cart:", err);
    if (err.isJoi) {
      return res.status(400).json({ status: false, error: "Validation error", details: err.message });
    }
    return res.status(500).json({ status: false, error: "An error occurred while adding product to cart", details: err.message });
  }
};

exports.checkProductInCart = async (req, res) => {
  try {
    const { userId } = req.user;
    const { mpItemId } = req.body;

    console.log('market place id', mpItemId);

    if (!mpItemId) {
      return res.status(400).json({
        status: false,
        message: "Product ID is required",
      });
    }

    // Get user's cart
    const existingCart = await ProductDao.getUserCartIdDao(userId);

    if (existingCart.length === 0) {
      return res.status(200).json({
        status: true,
        inCart: false,
        message: "Product not in cart",
      });
    }

    const cartId = existingCart[0].id;

    // Check if product exists in cart
    const existingProduct = await ProductDao.checkProductInCartDao(cartId, mpItemId);

    return res.status(200).json({
      status: true,
      inCart: existingProduct.length > 0,
      message: existingProduct.length > 0 ? "Product already in cart" : "Product not in cart",
      data: existingProduct.length > 0 ? existingProduct[0] : null
    });

  } catch (err) {
    console.error("Error checking product in cart:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while checking product in cart",
      details: err.message,
    });
  }
};

exports.getProductTypeCount = async (req, res) => {
  const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  console.log(fullUrl);
  try {
    const productCount = await ProductDao.getProductTypeCountDao();

    res.status(200).json({
      status: true,
      message: "Product count found.",
      productCount: productCount,
    });
  } catch (err) {
    console.error("Error during get product:", err);
    res.status(500).json({ error: "An error occurred during retrieval." });
  }
};

exports.getCategoryCounts = async (req, res) => {
  try {
    const categoryCounts = await ProductDao.getCategoryCountsDao();

    if (categoryCounts.length === 0) {
      return res.json({
        status: false,
        message: "No categories found",
        counts: [],
      });
    }

    res.status(200).json({
      status: true,
      message: "Category counts retrieved successfully",
      counts: categoryCounts,
    });
  } catch (err) {
    console.error("Error fetching category counts:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while fetching category counts",
    });
  }
};

exports.getCategoryCountsWholesale = async (req, res) => {
  try {
    const categoryCounts = await ProductDao.getCategoryCountsWholesaleDao();

    if (categoryCounts.length === 0) {
      return res.json({
        status: false,
        message: "No categories found",
        counts: [],
      });
    }

    res.status(200).json({
      status: true,
      message: "Category counts retrieved successfully",
      counts: categoryCounts,
    });
  } catch (err) {
    console.error("Error fetching category counts:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while fetching category counts",
    });
  }
};

exports.getAllSlides = async (req, res) => {
  try {
    const slides = await ProductDao.getAllSlidesDao();
    res.status(200).json({
      status: true,
      message: "Slides fetched successfully",
      slides,
    });
  } catch (err) {
    console.error("Error fetching slides:", err);
    res.status(500).json({ status: false, error: "Failed to fetch slides" });
  }
};

exports.addSlide = async (req, res) => {
  try {
    const slide = await ProductValidate.addSlideSchema.validateAsync(req.body);
    const result = await ProductDao.addSlideDao(slide);
    res.status(201).json({
      status: true,
      message: "Slide added successfully",
      data: result,
    });
  } catch (err) {
    console.error("Error adding slide:", err);
    res.status(400).json({
      status: false,
      error: err.details ? err.details[0].message : err.message,
    });
  }
};

exports.deleteSlide = async (req, res) => {
  const { id } = req.params;
  try {
    await ProductDao.deleteSlideDao(id);
    res.status(200).json({
      status: true,
      message: "Slide deleted successfully",
    });
  } catch (err) {
    console.error("Error deleting slide:", err);
    res.status(500).json({ status: false, error: "Failed to delete slide" });
  }
};

exports.getProductsByCategoryWholesale = async (req, res) => {
  const { category, search } = req.query;

  if (!category) {
    return res.status(400).json({
      status: false,
      message: "Category parameter is required",
    });
  }

  let userId = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      userId = decoded.id || decoded.userId || null;
    } catch (err) {
      userId = null;
    }
  }

  try {
    const products = await ProductDao.getProductsByCategoryDaoWholesale(category, search, userId);

    if (products.length === 0) {
      return res.json({
        status: false,
        message: search
          ? `No wholesale products found for category "${category}" matching "${search}"`
          : "No wholesale products found for this category",
        products: [],
      });
    }

    res.status(200).json({
      status: true,
      message: "Wholesale products found.",
      products: products,
    });
  } catch (err) {
    console.error("Error fetching wholesale products by category:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while fetching wholesale products.",
    });
  }
};

exports.getUserCart = async (req, res) => {
  try {
    const { userId } = req.user;

    // Get user's cart (includes creditBalance via JOIN)
    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);

    if (userCart.length === 0) {
      // Even with an empty cart, still fetch the user's credit balance
      const creditBalance = await ProductDao.getUserCreditBalanceDao(userId);

      return res.status(200).json({
        status: true,
        message: "Cart is empty",
        data: {
          cart: {
            cartId: 0,
            userId: userId,
            creditBalance: parseFloat(creditBalance) || 0,
          },
          packages: [],
          products: [],
          additionalItems: [],
          summary: {
            totalPackages: 0,
            totalProducts: 0,
            couponDiscount: 0,
          },
        },
      });
    }

    const cartId = userCart[0].cartId;
    const cartInfo = {
      ...userCart[0],
      creditBalance: parseFloat(userCart[0].creditBalance) || 0,
    };

    // Get packages in cart (includes selected add-ons)
    const cartPackages = await ProductDao.getCartPackagesDao(cartId);

    // The same packageId can repeat, so cache its queries
    const detailsCache = new Map();
    const getPackageData = (packageId) => {
      if (!detailsCache.has(packageId)) {
        detailsCache.set(
          packageId,
          Promise.all([
            ProductDao.getPackageDetailsDao(packageId),
            ProductDao.getPackageMarketplaceItemsDao(packageId),
          ])
        );
      }
      return detailsCache.get(packageId);
    };

    // Product types + marketplace items for any package (main or add-on)
    const getItems = async (packageId) => {
      const [packageItems, marketplaceRows] = await getPackageData(packageId);

      const itemsByType = {};
      marketplaceRows.forEach((row) => {
        (itemsByType[row.productTypeId] ||= []).push({
          id: row.marketplaceItemId,
          name: row.name,
          quantity: parseFloat(row.quantity) || 0,
          isEnable: row.isEnable,
        });
      });

      return packageItems.map((item) => ({
        name: item.name, // product type, e.g. "Up Country Fruit"
        quantity: item.quantity,
        hasSpecialBadge: false,
        marketplaceItems: itemsByType[item.productTypeId] || [],
      }));
    };

    // Add-ons are shown inside their main package, not as separate cards
    const mainPackages = cartPackages.filter((p) => p.useOfPack !== "Add-on");
    const mainIds = [...new Set(mainPackages.map((p) => p.packageId))];
    const addonRows = await ProductDao.getCartAddonsDao(cartId, mainIds);

    const addons = await Promise.all(
      addonRows.map(async (row) => {
        const quantity = Number(row.cartQty) || 0;

        return {
          mainId: row.mainId,
          id: row.packageId,
          packageName: row.packageName,
          image: row.image,
          description: row.description, // for the "Details" popup
          price: parseFloat(row.price) || 0,
          savings: Math.max(0, parseFloat(row.savings) || 0), // "Saves Rs. X" flag
          quantity,
          isAdded: quantity > 0,
          isAvailable: row.status === "Enabled" && row.isValid === 1,
          items: await getItems(row.packageId),
        };
      })
    );

    const packages = await Promise.all(
      mainPackages.map(async (pkg) => {
        const items = await getItems(pkg.packageId);

        return {
          id: pkg.packageId,
          cartItemId: pkg.cartItemId,
          packageName: pkg.packageName,
          totalItems: items.reduce((sum, item) => sum + item.quantity, 0),
          price: parseFloat(pkg.price),
          quantity: pkg.quantity,
          image: pkg.image,
          description: pkg.description,
          status: pkg.status,
          packageType: pkg.packageType,
          endDate: pkg.endDate,
          seasonalNotice: pkg.seasonalNotice, // null for non-seasonal packages
          items,
          addons: addons.filter((a) => a.mainId === pkg.packageId),
        };
      })
    );

    // Get individual products in cart
    const cartProducts = await ProductDao.getCartProductsDao(cartId);

    // Total saved: (comPrice - discountedPrice) * quantity in kg
    const savedAmount = cartProducts.reduce((sum, product) => {
      const comPrice = parseFloat(product.comPrice) || 0;
      const discountedPrice = parseFloat(product.discountedPrice) || 0;
      const rawQty = parseFloat(product.quantity) || 0;
      const unit = (product.unit || "").toLowerCase();
      const qtyInKg = unit === "g" ? rawQty / 1000 : rawQty;

      const diff = (comPrice - discountedPrice) * qtyInKg;
      return sum + (diff > 0 ? diff : 0);
    }, 0);

    // Format products for frontend
    const formattedProducts = cartProducts.map((product) => ({
      id: product.productId,
      cartItemId: product.cartItemId,
      name: product.name,
      unit: product.unit,
      quantity: parseFloat(product.quantity),
      discount: parseFloat(product.discount) || 0,
      price: parseFloat(product.discountedPrice || product.normalPrice),
      normalPrice: parseFloat(product.normalPrice),
      discountedPrice: parseFloat(product.discountedPrice) || null,
      comPrice: parseFloat(product.comPrice) || null,
      startValue: parseFloat(product.startValue) || null,
      changeby: parseFloat(product.changeby) || null,
      maxQuantity: parseFloat(product.maxQuantity),
      image: product.image,
      varietyNameEnglish: product.varietyNameEnglish,
      category: product.category,
      createdAt: product.createdAt,
      isEnable: product.isEnable,
    }));

    // Get cart summary
    const summary = await ProductDao.getCartSummaryDao(cartId);

    res.status(200).json({
      status: true,
      message: "Cart data retrieved successfully",
      data: {
        cart: cartInfo,
        packages,
        additionalItems: formattedProducts.length > 0
          ? [{ id: 2, packageName: "Selected Items", Items: formattedProducts }]
          : [],
        summary: {
          ...summary,
          couponDiscount: parseFloat(cartInfo.couponValue) || 0,
          savedAmount: parseFloat(savedAmount.toFixed(2)),
        },
      },
    });
  } catch (err) {
    console.error("Error retrieving cart:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while retrieving cart data",
      details: err.message,
    });
  }
};

// Update product quantity in cart
exports.updateCartProductQuantity = async (req, res) => {
  try {
    const { userId } = req.user;
    const { productId, quantity, unit } = req.body; // Extract unit

    if (!productId || !quantity || quantity <= 0) {
      return res.status(400).json({
        status: false,
        message: "Product ID and valid quantity are required",
      });
    }

    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);

    if (userCart.length === 0) {
      return res.status(404).json({ status: false, message: "Cart not found" });
    }

    const cartId = userCart[0].cartId;

    // Pass unit to DAO (optional — only updates if provided)
    const updateResult = await ProductDao.updateCartProductQuantityDao(
      cartId,
      productId,
      quantity,
      unit,
    );

    if (updateResult.affectedRows === 0) {
      return res.status(404).json({
        status: false,
        message: "Product not found in cart",
      });
    }

    res.status(200).json({
      status: true,
      message: "Product quantity updated successfully",
      data: { productId, quantity, unit },
    });
  } catch (err) {
    console.error("Error updating product quantity:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while updating product quantity",
      details: err.message,
    });
  }
};

// Update package quantity in cart
exports.updateCartPackageQuantity = async (req, res) => {
  try {
    const { userId } = req.user;
    const { packageId, quantity } = req.body;

    if (!packageId || !quantity || quantity <= 0) {
      return res.status(400).json({
        status: false,
        message: "Package ID and valid quantity are required"
      });
    }

    // Get user's cart
    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);

    if (userCart.length === 0) {
      return res.status(404).json({
        status: false,
        message: "Cart not found"
      });
    }

    const cartId = userCart[0].cartId;

    // Update package quantity
    const updateResult = await ProductDao.updateCartPackageQuantityDao(cartId, packageId, quantity);

    if (updateResult.affectedRows === 0) {
      return res.status(404).json({
        status: false,
        message: "Package not found in cart"
      });
    }

    res.status(200).json({
      status: true,
      message: "Package quantity updated successfully",
      data: {
        packageId,
        quantity
      }
    });

  } catch (err) {
    console.error("Error updating package quantity:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while updating package quantity",
      details: err.message
    });
  }
};

// Remove product from cart
exports.removeCartProduct = async (req, res) => {
  try {
    const { userId } = req.user;
    const { productId } = req.params;

    if (!productId) {
      return res.status(400).json({
        status: false,
        message: "Product ID is required"
      });
    }

    // Get user's cart
    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);

    if (userCart.length === 0) {
      return res.status(404).json({
        status: false,
        message: "Cart not found"
      });
    }

    const cartId = userCart[0].cartId;

    // Remove product from cart
    const removeResult = await ProductDao.removeCartProductDao(cartId, productId);

    if (removeResult.affectedRows === 0) {
      return res.status(404).json({
        status: false,
        message: "Product not found in cart"
      });
    }

    res.status(200).json({
      status: true,
      message: "Product removed from cart successfully"
    });

  } catch (err) {
    console.error("Error removing product from cart:", err);
    res.status(500).json({
      status: false,
      error: "An error occurred while removing product from cart",
      details: err.message
    });
  }
};

// Remove one unit of a package (main or add-on) from the cart
exports.removeCartPackage = async (req, res) => {
  try {
    const { userId } = req.user;
    const { packageId } = req.params;

    if (!packageId) {
      return res.status(400).json({
        status: false,
        message: "Package ID is required",
      });
    }

    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);

    if (userCart.length === 0) {
      return res.status(404).json({
        status: false,
        message: "Cart not found",
      });
    }

    const cartId = userCart[0].cartId;

    const cartPackage = await ProductDao.getCartPackageDao(cartId, packageId);

    if (!cartPackage || cartPackage.length === 0) {
      return res.status(404).json({
        status: false,
        message: "Package not found in cart",
      });
    }

    const currentQty = cartPackage[0].qty;

    const removeResult = currentQty > 1
      ? await ProductDao.decrementCartPackageQtyDao(cartId, packageId)
      : await ProductDao.removeCartPackageDao(cartId, packageId);

    if (removeResult.affectedRows === 0) {
      return res.status(404).json({
        status: false,
        message: "Failed to update cart",
      });
    }

    // If a main package is now gone, delete add-ons that no other
    // main package in this cart still offers
    if (currentQty <= 1) {
      await ProductDao.removeOrphanAddonsDao(cartId);
    }

    return res.status(200).json({
      status: true,
      message: currentQty > 1
        ? "Package quantity decreased successfully"
        : "Package removed from cart successfully",
    });
  } catch (err) {
    console.error("Error removing package from cart:", err);
    return res.status(500).json({
      status: false,
      error: "An error occurred while removing package from cart",
      details: err.message,
    });
  }
};

exports.bulkRemoveCartProducts = async (req, res) => {
  try {
    const { userId } = req.user;
    const { productIds } = req.body;

    console.log('product ids', req.body);
    console.log('userId', req.user);

    // Validate input
    if (!productIds || !Array.isArray(productIds) || productIds.length === 0) {
      return res.status(400).json({
        status: false,
        message: "Product IDs array is required"
      });
    }

    // Convert to integers and filter valid IDs
    const validIds = productIds
      .map(id => parseInt(id, 10))
      .filter(id => !isNaN(id) && id > 0);

    if (validIds.length === 0) {
      return res.status(400).json({
        status: false,
        message: "No valid product IDs provided"
      });
    }

    // Get user's cart
    const userCart = await ProductDao.getUserCartWithDetailsDao(userId);
    if (!userCart || userCart.length === 0) {
      return res.status(404).json({
        status: false,
        message: "Cart not found"
      });
    }

    const cartId = userCart[0].cartId;

    // Bulk remove products
    const result = await ProductDao.bulkRemoveCartProductsDao(cartId, validIds);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        status: false,
        message: "No products found in cart to remove"
      });
    }

    res.status(200).json({
      status: true,
      message: `${result.affectedRows} products removed from cart successfully`,
      removedCount: result.affectedRows
    });

  } catch (error) {
    console.error("Error bulk removing products from cart:", error);
    res.status(500).json({
      status: false,
      message: "Failed to remove products from cart",
      error: error.message
    });
  }
};

// Frontend tab label -> category values stored in cropgroup.category
const TAB_CATEGORIES = {
  "Vegetables & Mushrooms": ["Vegetables", "Mushrooms"],
  "Fruits": ["Fruit"],
  "Cereals & Legumes": ["Cereals", "Legumes"],
  "Spices": ["Spices"],
};

exports.getSuggestedItemsForNewUser = async (req, res) => {
  try {
    const { userId } = req.user;
    const { category } = req.query; // tab label, e.g. "Vegetables & Mushrooms"

    console.log('Fetching suggestions for userId:', userId, 'category:', category);

    const isAll = !category || category === "All Produce";
    let categories = [];

    if (!isAll) {
      categories = TAB_CATEGORIES[category];
      if (!categories) {
        return res.status(400).json({
          status: false,
          message: "Invalid category"
        });
      }
    }

    const suggestions = await ProductDao.getSuggestedItemsForNewUserDao(
      userId,
      categories
    );

    if (!suggestions || suggestions.length === 0) {
      // Only "All Produce" being empty is an error; an empty tab is a valid result
      if (isAll) {
        return res.status(404).json({
          status: false,
          message: "No suggestions found for this user"
        });
      }
      return res.status(200).json({
        status: true,
        message: "No items in this category",
        items: []
      });
    }

    res.status(200).json({
      status: true,
      message: "Suggested items fetched successfully",
      items: suggestions
    });

  } catch (error) {
    console.error("Error fetching suggested items for new user:", error);
    res.status(500).json({
      status: false,
      message: "Failed to fetch suggested items",
      error: error.message
    });
  }
};

exports.excludeItems = async (req, res) => {
  try {
    const { userId } = req.user; // Ensure middleware sets req.user
    const { items } = req.body;  // Expecting an array of displayNames

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        status: false,
        message: "No items provided to exclude",
      });
    }

    // Debug log
    console.log(`Excluding items for userId ${userId}:`, items);

    const result = await ProductDao.insertExcludeItemsDao(userId, items);

    res.status(200).json({
      status: true,
      message: "Excluded items saved successfully",
      result,
    });

  } catch (error) {
    console.error("Error excluding items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to save excluded items",
      error: error.message,
    });
  }
};

exports.getExcludedItems = async (req, res) => {
  try {
    const { userId } = req.user; // auth middleware should set this
    console.log('userId for excluded items', userId);

    const savedItems = await ProductDao.getExcludedItemsDao(userId);

    res.status(200).json({
      status: true,
      items: savedItems,
    });

    console.log('saved items', savedItems);

  } catch (error) {
    console.error("Error fetching excluded items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to fetch excluded items",
      error: error.message,
    });
  }
};

exports.deleteExcludedItems = async (req, res) => {
  try {
    const { userId } = req.user;
    const { items } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        status: false,
        message: "No items provided for deletion",
      });
    }

    const result = await ProductDao.deleteExcludedItemsDao(userId, items);

    return res.status(200).json({
      status: true,
      message: "Excluded items deleted successfully",
      result,
    });
  } catch (error) {
    console.error("Error deleting excluded items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to delete excluded items",
      error: error.message,
    });
  }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const { userId } = req.user; // Assumes auth middleware sets req.user

    // Debug log
    console.log(`Updating firstTimeUser for userId ${userId}`);
    const result = await ProductDao.updateUserStatusDao(userId);

    if (result.affectedRows === 0) {
      return res.status(400).json({
        status: false,
        message: "User not found or already marked as non-first-time user",
      });
    }

    res.status(200).json({
      status: true,
      message: "User status updated successfully",
    });
  } catch (error) {
    console.error("Error updating user status:", error);
    res.status(500).json({
      status: false,
      message: "Failed to update user status",
      error: error.message,
    });
  }
};

exports.getSuggestedItems = async (req, res) => {
  try {
    const { userId } = req.user;
    const { category, search } = req.query; // NEW

    console.log('Fetching suggestions for userId:', userId);

    const suggestions = await ProductDao.getSuggestedItemsDao(userId, {
      category,
      search,
    }); // CHANGED

    // CHANGED: an empty filter result isn't an error
    res.status(200).json({
      status: true,
      message: "Suggested items fetched successfully",
      items: suggestions || [],
    });

  } catch (error) {
    console.error("Error fetching suggested items for new user:", error);
    res.status(500).json({
      status: false,
      message: "Failed to fetch suggested items",
      error: error.message
    });
  }
};

exports.searchProductsAndPackages = async (req, res) => {
  try {
    // Get search term from query parameters
    const { search } = req.query;

    // Validate search parameter
    if (!search || search.trim() === '') {
      return res.status(400).json({
        status: 'error',
        message: 'Search parameter is required and cannot be empty'
      });
    }

    // Trim the search term to remove extra spaces
    const searchTerm = search.trim();

    // Call DAO function
    const results = await ProductDao.searchProductsAndPackagesDao(searchTerm);

    // Return successful response
    res.status(200).json({
      status: 'success',
      message: `Found ${results.length} items matching "${searchTerm}"`,
      data: results,
      count: results.length
    });

  } catch (error) {
    console.error('Error in searchProductsAndPackages controller:', error);
    res.status(500).json({
      status: 'error',
      message: 'Internal server error occurred while searching',
      error: error.message
    });
  }
};

exports.getIncludedSuggestionsItems = async (req, res) => {
  try {
    const { userId } = req.user;
    console.log('userId for included items', userId);

    const savedItems = await ProductDao.getIncludedItemsDao(userId);

    res.status(200).json({
      status: true,
      items: savedItems,
    });

    console.log('saved items', savedItems);

  } catch (error) {
    console.error("Error fetching included items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to fetch included items",
      error: error.message,
    });
  }
};

exports.addIncludedItems = async (req, res) => {
  try {
    const { userId } = req.user;
    const { items } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        status: false,
        message: "No items provided to include",
      });
    }

    // Debug log
    console.log(`Including items for userId ${userId}:`, items);

    const result = await ProductDao.insertIncludedItemsDao(userId, items);

    res.status(200).json({
      status: true,
      message: "Included items saved successfully",
      result,
    });

  } catch (error) {
    console.error("Error including items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to save included items",
      error: error.message,
    });
  }
};

exports.deleteIncludedItems = async (req, res) => {
  try {
    const { userId } = req.user;
    const { items } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        status: false,
        message: "No items provided for deletion",
      });
    }

    const result = await ProductDao.deleteIncludedItemsDao(userId, items);

    return res.status(200).json({
      status: true,
      message: "Included items deleted successfully",
      result,
    });
  } catch (error) {
    console.error("Error deleting included items:", error);
    res.status(500).json({
      status: false,
      message: "Failed to delete included items",
      error: error.message,
    });
  }
};


const TIME_ZONE = "Asia/Colombo";
const parseUTC = (dateStr) => new Date(`${dateStr}T00:00:00Z`);

const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

// "Oct 14"
const formatShort = (dateStr) =>
  parseUTC(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

// "Oct 14th"
const formatShortOrdinal = (dateStr) => {
  const d = parseUTC(dateStr);
  const month = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `${month} ${ordinal(d.getUTCDate())}`;
};

// "17th October"
const formatDayMonthLong = (dateStr) => {
  const d = parseUTC(dateStr);
  const month = d.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  return `${ordinal(d.getUTCDate())} ${month}`;
};

// Returns a new Date that is `days` earlier than `date`
const subtractDays = (date, days) => {
  if (date instanceof Date) {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() - days);
    return d;
  }

  // "YYYY-MM-DD" string in, "YYYY-MM-DD" string out
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date));
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  }

  return date; // unknown format: leave unchanged rather than produce Invalid Date
};

exports.getCheckoutScheduleInfo = async (req, res) => {
  try {
    const { userId, buyerType } = req.user;

    // 1. Get the cart id
    const userCart = await ProductDao.getUserCartIdDao(userId);
    const cartId = userCart.length > 0 ? userCart[0].id : null;

    // 2. Compute the schedule window
    const checkoutPkgs = await ProductDao.getCheckoutPackagesDao(userId);
    const win = getScheduleWindow(checkoutPkgs, buyerType);

    // 3. Pull the values off `win`
    const {
      gapDays,
      earliestDate,        // ESPD (gap-based)
      minDeliveryDate,     // blocking date: earliest selectable
      latestDate,
      isAfterCutoff,
      isTempMinApplied,
      startLimitingPackage: startLimit,
      endLimitingPackage: endLimit,
      gapEarliest,
    } = win;

    const isSchedulable =
      win.isSchedulable ?? (!latestDate || minDeliveryDate <= latestDate);

    // 4. Cart packages (schedule range starts at the selectable date) and phone
    const packages = cartId
      ? await ProductDao.getCartPackagesDao(cartId, minDeliveryDate)
      : [];
    const userPhone = await ProductDao.getUserPhoneDao(userId);

    // 5. Free delivery: a confirmed "Ordered" order already exists on that date
    const hasOrderOnDate = isSchedulable
      ? await ProductDao.hasConfirmedOrderOnDateDao(userId, minDeliveryDate)
      : false;
    const freeDeliveryDate = hasOrderOnDate ? minDeliveryDate : null;

    console.log(freeDeliveryDate, "freeDeliveryDate");

    const hasOneTimePackages = packages.some((p) => p.packageType === "One Time");
    const hasRecurringPackages = packages.some((p) => p.packageType === "Recurring");
    const startPushedEarliest = !!startLimit && startLimit.startDate > gapEarliest;

    // Last date an order can be scheduled = endDate - 2 days (same as latestDate)
    const lastOrderDate = latestDate;

    let note = `A ${gapDays}-day gap is required.`;

    // TEMPORARY: explain why the selectable date is pushed out
    if (isTempMinApplied) {
      note += ` Deliveries will begin from ${formatDayMonthLong(minDeliveryDate)}.`;
    }
    if (startPushedEarliest) {
      note += ` Packages starting on the ${formatDayMonthLong(startLimit.startDate)} can be ordered from the ${formatShortOrdinal(minDeliveryDate)}.`;
    }
    if (endLimit && isSchedulable) {
      note += ` Packages expiring on the ${formatDayMonthLong(subtractDays(endLimit.endDate, 2))} can be ordered between the ${formatShortOrdinal(minDeliveryDate)} - ${formatDayMonthLong(lastOrderDate)}.`;
    }

    let rangeText;
    if (!latestDate) {
      rangeText = `Scheduling available from ${formatShort(minDeliveryDate)} onward.`;
    } else if (isSchedulable) {
      rangeText = `Available schedule dates: ${formatShortOrdinal(minDeliveryDate)} - ${formatDayMonthLong(lastOrderDate)}`;
    } else {
      rangeText = `No delivery dates are available. A package in your cart expires too soon (last possible date was ${formatShort(latestDate)}).`;
    }

    return res.status(200).json({
      status: true,
      message: "Checkout schedule info retrieved successfully",
      data: {
        buyerType,
        hasOneTimePackages,
        hasRecurringPackages,
        isAfterCutoff,
        gapDays,
        earliestDate,        // ESPD
        minDeliveryDate,     // earliest selectable date
        latestDate,
        isSchedulable,
        isTempMinApplied,
        freeDeliveryDate,    // "YYYY-MM-DD" or null
        limitingPackageId: endLimit ? endLimit.packageId : null,
        startLimitingPackageId: startLimit ? startLimit.packageId : null,
        note,
        rangeText,
        packages,
        oneTimePackages: packages.filter((p) => p.packageType === "One Time"),
        phoneCode: userPhone?.phoneCode || "+94",
        phoneNumber: userPhone?.phoneNumber || null,
      },
    });
  } catch (err) {
    console.error("Error retrieving checkout schedule info:", err);
    return res.status(500).json({
      status: false,
      error: "An error occurred while retrieving checkout schedule info",
      details: err.message,
    });
  }
};

exports.validateCartItems = async (req, res) => {
  try {
    const { userId } = req.user;

    const carts = await ProductDao.getUserCartIdDao(userId);
    const cartId = carts[0]?.id;

    // No cart means nothing is disabled; the page's own empty-cart handling applies
    if (!cartId) {
      return res.status(200).json({
        status: true,
        hasUnavailableItems: false,
        data: { packages: [], products: [] },
      });
    }

    const { packages, products } = await ProductDao.getCartDisabledItemsDao(cartId);
    const hasUnavailableItems = packages.length > 0 || products.length > 0;

    return res.status(200).json({
      status: true,
      hasUnavailableItems,
      message: hasUnavailableItems
        ? "Some items in your cart are no longer available."
        : "All cart items are available.",
      data: { packages, products },
    });
  } catch (err) {
    console.error("Error validating cart items:", err);
    return res.status(500).json({
      status: false,
      message: "Failed to validate cart items",
    });
  }
};