require("dotenv").config();
const express = require("express");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const app = express();
const PORT = 3000;

app.use(express.json());

/**
 * =========================
 * HEALTH CHECK
 * =========================
 */
app.get("/health", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", db: "connected" });
  } catch (error) {
    res.status(500).json({ status: "error", error: error.message });
  }
});

/**
 * =========================
 * CREATE USER + WALLET
 * =========================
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
      include: {
        wallet: true,
      },
    });

    res.status(201).json(user);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * =========================
 * CREATE DEPOSIT (PENDING)
 * =========================
 */
app.post("/wallet/deposits", async (req, res) => {
  const { userId, amount } = req.body;

  if (!userId || !amount) {
    return res.status(400).json({
      error: "userId and amount are required",
    });
  }

  try {
    const deposit = await prisma.deposit.create({
      data: {
        userId,
        amount,
      },
    });

    res.status(201).json(deposit);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * =========================
 * ADMIN: APPROVE DEPOSIT
 * =========================
 */
app.post("/admin/deposits/:id/approve", async (req, res) => {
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
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * =========================
 * ADMIN: LIST DEPOSITS
 * =========================
 */
app.get("/admin/deposits", async (req, res) => {
  const deposits = await prisma.deposit.findMany({
    orderBy: { createdAt: "desc" },
  });

  res.json(deposits);
});

/**
 * =========================
 * ADMIN: CREATE INVESTMENT PLAN
 * =========================
 */
app.post("/admin/plans", async (req, res) => {
  const { name, durationMonths, monthlyROI, minAmount } = req.body;

  if (!name || !durationMonths || !monthlyROI || !minAmount) {
    return res.status(400).json({ error: "Missing fields" });
  }

  try {
    const plan = await prisma.investmentPlan.create({
      data: {
        name,
        durationMonths,
        monthlyROI,
        minAmount,
      },
    });

    res.status(201).json(plan);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * =========================
 * USER: INVEST
 * =========================
 */
app.post("/invest", async (req, res) => {
  const { userId, planId, principal } = req.body;

  if (!userId || !planId || !principal) {
    return res.status(400).json({ error: "Missing fields" });
  }

  try {
    const investment = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({
        where: { userId },
      });

      if (!wallet || wallet.mainBalance < principal) {
        throw new Error("Insufficient balance");
      }

      const plan = await tx.investmentPlan.findUnique({
        where: { id: planId },
      });

      if (!plan || !plan.isActive) {
        throw new Error("Invalid investment plan");
      }

      if (principal < plan.minAmount) {
        throw new Error("Amount below minimum investment");
      }

      const expectedReturn =
        principal +
        principal * (Number(plan.monthlyROI) / 100) * plan.durationMonths;

      const endDate = new Date();
      endDate.setMonth(endDate.getMonth() + plan.durationMonths);

      await tx.wallet.update({
        where: { userId },
        data: {
          mainBalance: { decrement: principal },
          investmentBalance: { increment: principal },
        },
      });

      return tx.investment.create({
        data: {
          userId,
          planId,
          principal,
          expectedReturn,
          endDate,
        },
      });
    });

    res.status(201).json(investment);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * =========================
 * SERVER START
 * =========================
 */
app.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
});
