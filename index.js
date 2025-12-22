const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const express = require("express");
const cors = require("cors");
require("dotenv").config();
const admin = require("firebase-admin");

const app = express();
const port = process.env.PORT || 5000;
const stripe = require("stripe")(process.env.STRIPE_SECRATE);
const crypto = require("crypto");

app.use(cors());
app.use(express.json());

const decoded = Buffer.from(process.env.FB_Key, "base64").toString("utf8");
const serviceAccount = JSON.parse(decoded);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const verifyFBToken = async (req, res, next) => {
  const token = req.headers.authorization;
  if (!token) {
    return res.status(401).send({ message: "Unauthorized access" });
  }

  try {
    const idToken = token.split(" ")[1];
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    req.decoded_email = decodedToken.email;
    next();
  } catch (err) {
    return res.status(401).send({ message: "Unauthorized access" });
  }
};

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@b12a10-server-cluster.hig91a4.mongodb.net/?appName=B12A10-Server-Cluster`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    const database = client.db("b12a11-bludlyDB");
    const userCollections = database.collection("user");
    const requestsCollections = database.collection("request");
    const paymentsCollections = database.collection("payments");

    app.post("/users", async (req, res) => {
      const userInfo = req.body;
      userInfo.createdAt = new Date();
      userInfo.role = "donor";
      userInfo.status = "active";
      const result = await userCollections.insertOne(userInfo);
      res.send(result);
    });

    app.get("/users", verifyFBToken, async (req, res) => {
      const result = await userCollections.find().toArray();
      res.send(result);
    });

    app.get("/users/role/:email", async (req, res) => {
      const { email } = req.params;
      const result = await userCollections.findOne({ email });
      res.send(result);
    });

    app.get("/users/:email", async (req, res) => {
      const email = req.params.email;
      const result = await userCollections.findOne({ email });
      res.send(result);
    });

    app.patch("/users/update/:email", verifyFBToken, async (req, res) => {
      const email = req.params.email;
      const updatedUser = req.body;
      const filter = { email };
      const updateDoc = {
        $set: {
          name: updatedUser.name,
          district: updatedUser.district,
          upazila: updatedUser.upazila,
          bloodGroup: updatedUser.bloodGroup,
          mainPhotoURL: updatedUser.mainPhotoURL,
        },
      };
      const result = await userCollections.updateOne(filter, updateDoc);
      res.send(result);
    });

    app.patch("/update/user/status", verifyFBToken, async (req, res) => {
      const { email, status } = req.query;
      const result = await userCollections.updateOne(
        { email },
        { $set: { status } }
      );
      res.send(result);
    });

    app.patch("/update/user/role", verifyFBToken, async (req, res) => {
      const { email, role } = req.query;
      const result = await userCollections.updateOne(
        { email },
        { $set: { role } }
      );
      res.send(result);
    });

    app.post("/requests", verifyFBToken, async (req, res) => {
      const data = req.body;
      data.donationStatus = "Pending"; // Initial status
      data.createdAt = new Date();
      const result = await requestsCollections.insertOne(data);
      res.send(result);
    });

    app.get("/donation-requests", async (req, res) => {
      const result = await requestsCollections.find().toArray();
      res.send(result);
    });

    app.get("/my-request", verifyFBToken, async (req, res) => {
      const email = req.decoded_email;
      const size = parseInt(req.query.size) || 10;
      const page = parseInt(req.query.page) || 0;
      const query = { requesterEmail: email };

      const result = await requestsCollections
        .find(query)
        .limit(size)
        .skip(size * page)
        .toArray();

      const totalRequest = await requestsCollections.countDocuments(query);
      res.send({ request: result, totalRequest });
    });

    app.post("/create-payment-checkout", async (req, res) => {
      const information = req.body;
      const amount = parseInt(information.donateAmount) * 100;

      const session = await stripe.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: amount,
              product_data: {
                name: "please Donate",
              },
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        metadata: {
          donorName: information?.donorName,
        },
        customer_email: information?.donorEmail,
        success_url: `${process.env.SITE_DOMAIN}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.SITE_DOMAIN}/payment-cancelled`,
      });

      res.send({ url: session.url });
    });

    app.post("/success-payment", async (req, res) => {
      const { session_id } = req.query;

      try {
        const session = await stripe.checkout.sessions.retrieve(session_id);

        if (session.payment_status === "paid") {
          const transactionId = session.payment_intent;

          const existingPayment = await paymentsCollections.findOne({
            transactionId,
          });

          if (existingPayment) {
            console.log("Payment already exists in DB");
            return res.send(existingPayment);
          }

          const paymentInfo = {
            amount: session.amount_total / 100,
            currency: session.currency,
            donorEmail: session.customer_email,
            transactionId: transactionId,
            payment_status: session.payment_status,
            customer_name: session.customer_details?.name,
            paidAt: new Date(),
          };

          const result = await paymentsCollections.insertOne(paymentInfo);

          if (result.acknowledged) {
            console.log("New Payment Saved Successfully");

            return res.send({ ...paymentInfo, _id: result.insertedId });
          }
        } else {
          return res.status(400).send({ message: "Payment not completed" });
        }
      } catch (error) {
        console.error("Stripe/DB Error:", error);
        res.status(500).send({ error: error.message });
      }
    });

    app.get("/request-details/:id", async (req, res) => {
      try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const result = await requestsCollections.findOne(query);
        res.send(result);
      } catch (err) {
        res.status(400).send({ message: "Invalid ID format" });
      }
    });

    app.patch("/requests/accept/:id", verifyFBToken, async (req, res) => {
      const id = req.params.id;
      const { donorName, donorEmail } = req.body;
      const filter = { _id: new ObjectId(id) };
      const updateDoc = {
        $set: {
          donorName,
          donorEmail,
          donationStatus: "inprogress",
        },
      };
      const result = await requestsCollections.updateOne(filter, updateDoc);
      res.send(result);
    });

    app.get("/search-requests", async (req, res) => {
      const { bloodGroup, district, upazila } = req.query;
      const query = {};

      if (bloodGroup) query.bloodGroup = bloodGroup;
      if (district) query.district = district;
      if (upazila) query.upazila = upazila;

      const result = await requestsCollections.find(query).toArray();
      res.send(result);
      console.log(query);
      console.log(result);
    });

    app.get("/admin-stats", verifyFBToken, async (req, res) => {
      try {
        const totalUsers = await userCollections.countDocuments({
          role: "donor",
        });

        const totalRequests = await requestsCollections.countDocuments();

        const payments = await paymentsCollections.find().toArray();
        const totalFunds = payments.reduce(
          (sum, payment) => sum + payment.amount,
          0
        );

        res.send({
          totalUsers,
          totalFunds,
          totalRequests,
        });
      } catch (error) {
        console.error("Error fetching stats:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    app.get("/payments", verifyFBToken, async (req, res) => {
      try {
        const result = await paymentsCollections
          .find()
          .sort({ paidAt: -1 })
          .toArray();
        res.send(result);
      } catch (error) {
        console.error("Error fetching payments:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    await client.db("admin").command({ ping: 1 });
    console.log("MongoDB connected successfully!");
  } finally {
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("Bludly Server is running");
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
