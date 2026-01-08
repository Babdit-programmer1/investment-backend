require("dotenv").config();
const express = require("express");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const app = express();
const PORT = 3000;

app.use(express.json());

/**
 * ============================
 * Admin Middleware (Owner Only)
 * ============================
 */
function requireAdmin(req, res, next) {
  const adminEmail = req.headers["x-admin-email"];

  if (!adminEmail) {
    return res.status(401).json({ error: "Admin email required" });
  }

  if (adminEmail !== process.env.OWNER_EMAIL) {
    return res.status(403).json({ error: "Forbidden" });
  }

  next();
}

/**
 * ============
 * Health Check
 * ============
 */
app.get("/health", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", db: "connected" });
  } catch (e) {
    res.status(500).json({ status: "error", error: e.message });
  }
});

/**
 * =======================
 * Create User + Wallet
 * =======================
 */
app.post("/users", async (req, res) => {
  const { email, fullName } = req.body;

  if (!email || !fullName) {
    return res.status(400).json({ error: "email and fullName required" });
  }

  try {
    const user = await prisma.user.create({
      data: {
        email,
        fullName,
        wallet: { create: {} },
      },
      include: { wallet: true },
    });

    res.status(201).json(user);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * =======================
 * Create Deposit (PENDING)
 * =======================
 */
app.post("/wallet/deposits", async (req, res) => {
  const { userId, amount } = req.body;

  if (!userId || !amount) {
    return res.status(400).json({ error: "userId and amount required" });
  }

  try {
    const deposit = await prisma.deposit.create({
      data: { userId, amount },
    });

    res.status(201).json(deposit);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * =======================
 * Admin: List Deposits
 * =======================
 */
app.get("/admin/deposits", requireAdmin, async (req, res) => {
  const deposits = await prisma.deposit.findMany({
    orderBy: { createdAt: "desc" },
  });

  res.json(deposits);
});

/**
 * =======================
 * Admin: Approve Deposit
 * =======================
 */
app.post("/admin/deposits/:id/approve", requireAdmin, async (req, res) => {
  const depositId = req.params.id;

  try {
    const wallet = await prisma.$transaction(async (tx) => {
      const deposit = await tx.deposit.findUnique({
        where: { id: depositId },
      });

      if (!deposit || deposit.status !== "PENDING") {
        throw new Error("Invalid deposit");
      }

      const updatedWallet = await tx.wallet.update({
        where: { userId: deposit.userId },
        data: {
          mainBalance: { increment: deposit.amount },
        },
      });

      await tx.deposit.update({
        where: { id: depositId },
        data: { status: "APPROVED" },
      });

      return updatedWallet;
    });

    res.json({ success: true, wallet });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
/**
 * =======================
 * Admin: List Platform Wallets
 * =======================
 */
app.get("/admin/platform-wallets", requireAdmin, async (req, res) => {
  const wallets = await prisma.platformWallet.findMany({
    orderBy: { createdAt: "desc" },
  });
  res.json(wallets);
});

/**
 * =======================
 * Admin: Set / Rotate Deposit Wallet
 * =======================
 */
app.post("/admin/platform-wallets", requireAdmin, async (req, res) => {
  const { chain, address } = req.body;

  if (!chain || !address) {
    return res.status(400).json({ error: "chain and address required" });
  }

  // deactivate previous wallet for same chain
  await prisma.platformWallet.updateMany({
    where: { chain, isActive: true },
    data: { isActive: false },
  });

  const wallet = await prisma.platformWallet.create({
    data: { chain, address },
  });

  res.status(201).json(wallet);
});
/**
 * =======================
 * Get Active Deposit Wallets
 * =======================
 */
app.get("/platform-wallets", async (req, res) => {
  const wallets = await prisma.platformWallet.findMany({
    where: { isActive: true },
  });
  res.json(wallets);
});
/**
 * =======================
 * Admin: Seed Prestige Plans
 * =======================
 */
app.post("/admin/seed-plans", requireAdmin, async (req, res) => {
  const plans = await prisma.investmentPlan.createMany({
    data: [
      {
        name: "Monaco Private Real Estate Fund",
        durationMonths: 12,
        monthlyROI: 18.0,
        minAmount: 85000,
      },
      {
        name: "Geneva Art & Collectibles Vault",
        durationMonths: 9,
        monthlyROI: 22.0,
        minAmount: 120000,
      },
      {
        name: "Dubai Infrastructure Yield Plan",
        durationMonths: 6,
        monthlyROI: 15.0,
        minAmount: 200000,
      },
    ],
  });

  res.json({ success: true, plans });
});

/**
 * =======================
 * Start Investment
 * =======================
 */
app.post("/investments/start", async (req, res) => {
  const { userId, planId, amount } = req.body;

  if (!userId || !planId || !amount) {
    return res.status(400).json({ error: "Missing fields" });
  }

  try {
    const investment = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { userId } });

      if (!wallet || wallet.mainBalance < amount) {
        throw new Error("Insufficient balance");
      }

      const plan = await tx.investmentPlan.findUnique({
        where: { id: planId },
      });

      if (!plan || !plan.isActive) {
        throw new Error("Invalid plan");
      }

      const endDate = new Date();
      endDate.setMonth(endDate.getMonth() + plan.durationMonths);

      const expectedReturn =
        amount *
        (Number(plan.monthlyROI) / 100) *
        plan.durationMonths;

      await tx.wallet.update({
        where: { userId },
        data: {
          mainBalance: { decrement: amount },
          investmentBalance: { increment: amount },
        },
      });

      return tx.investment.create({
        data: {
          userId,
          planId,
          principal: amount,
          expectedReturn,
          endDate,
        },
      });
    });

    res.status(201).json(investment);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * =======================
 * Admin: List Investments
 * =======================
 */
app.get("/admin/investments", requireAdmin, async (req, res) => {
  const investments = await prisma.investment.findMany({
    include: { user: true, plan: true },
    orderBy: { createdAt: "desc" },
  });

  res.json(investments);
});

/**
 * ============
 * Start Server
 * ============
 */
app.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
});