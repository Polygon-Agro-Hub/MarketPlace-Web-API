const express = require('express');
require('dotenv').config();
const cors = require('cors');
const http = require('http');


const { admin, plantcare, collectionofficer } = require('./startup/database');

//routers
const authRoutes = require('./routes/Auth');
const productRoutes = require('./routes/Product');
const userRoutes = require('./routes/user');
const retailOrderRoutes = require('./routes/RetailOrder');
const cartRoutes = require('./routes/Cart');
const upload = require("./routes/upload.router");
const paymentGatewayRoutes = require('./routes/paymentGateway');
const orderSubcriptionsRoutes = require('./routes/OrderSubcriptions');
const cornRoutes = require('./routes/Corn');


const app = express();
const port = process.env.PORT || 3200;
app.use(cors({ origin: '*' }));
app.use(
  express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));
const server = http.createServer(app);


const { initSocket } = require('./socket');
initSocket(server);

const { startCatalogChangeWatcher } = require('./catalogChangeWatcher');
startCatalogChangeWatcher();
const { startCreditBalanceWatcher } = require('./creditBalanceWatcher');
startCreditBalanceWatcher();



//DB connections
admin.getConnection((err, connection) => {
  if (err) {
    console.error('Error connecting to the database in index.js (admin):', err);
    return;
  }
  console.log('Connected to the MySQL database in server.js (admin).');
  connection.release();
});

plantcare.getConnection((err, connection) => {
  if (err) {
    console.error('Error connecting to the database in index.js (plantcare):', err);
    return;
  }
  console.log('Connected to the MySQL database in server.js (plantcare).');
  connection.release();
});

collectionofficer.getConnection((err, connection) => {
  if (err) {
    console.error('Error connecting to the database in index.js (collectionofficer):', err);
    return;
  }
  console.log('Connected to the MySQL database in server.js.(collectionofficer)');
  connection.release();
});

// marketPlace.getConnection((err, connection) => {
//   if (err) {
//     console.error('Error connecting to the database in index.js (marketPlace):', err);
//     return;
//   }
//   console.log('Connected to the MySQL database in server.js.(marketPlace)');
//   connection.release();
// });

// dash.getConnection((err, connection) => {
//   if (err) {
//     console.error('Error connecting to the database in index.js (dash):', err);
//     return;
//   }
//   console.log('Connected to the MySQL database in server.js.(dash)');
//   connection.release();
// });

app.use('/api/test', (req, res) => { res.json("Testing run 2/2,2.03!") })
app.use('/api/auth', authRoutes);
app.use('/api/product', productRoutes);
app.use('/api/user', userRoutes);
app.use('/api/retail-order', retailOrderRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/upload', upload);
app.use('/api/payment', paymentGatewayRoutes);
app.use('/api/order-subscription', orderSubcriptionsRoutes);
app.use('/corn', cornRoutes);

server.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
  console.log(`🔌 Socket.io server is running and attached to port ${port}`);
});

module.exports = app;