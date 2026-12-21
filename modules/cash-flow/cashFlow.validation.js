const Joi = require('joi');

const openCashRegister = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        date: Joi.string().allow('', null).optional(),
        openingCash: Joi.number().min(0).optional(),
        openingNotes: Joi.string().allow('', null).max(500).optional()
    })
};

const closeCashRegister = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        date: Joi.string().allow('', null).optional(),
        actualCashCounted: Joi.number().min(0).required(),
        cashDroppedToSafe: Joi.number().min(0).default(0),
        denominations: Joi.object().unknown(true).allow(null).optional(),
        closingNotes: Joi.string().allow('', null).max(500).optional()
    })
};

const reopenCashRegister = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        date: Joi.string().required(),
        reason: Joi.string().min(3).max(500).required()
    })
};

const createExpense = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        category: Joi.string().min(2).max(50).required(),
        amount: Joi.number().positive().required(),
        paymentMethod: Joi.string().valid('cash', 'upi', 'bank', 'card').default('cash'),
        referenceNo: Joi.string().allow('', null).max(100).optional(),
        date: Joi.string().allow('', null).optional(),
        notes: Joi.string().allow('', null).max(500).optional()
    })
};

const updateExpense = {
    body: Joi.object({
        category: Joi.string().min(2).max(50).optional(),
        amount: Joi.number().positive().optional(),
        paymentMethod: Joi.string().valid('cash', 'upi', 'bank', 'card').optional(),
        referenceNo: Joi.string().allow('', null).max(100).optional(),
        notes: Joi.string().allow('', null).max(500).optional()
    }).min(1)
};

const cashMovement = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        type: Joi.string().valid('cash_in', 'cash_out').required(),
        amount: Joi.number().positive().required(),
        source: Joi.string().min(2).max(80).default('manual_adjustment'),
        notes: Joi.string().allow('', null).max(500).optional(),
        date: Joi.string().allow('', null).optional()
    })
};

const recordSettlement = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        settlementDate: Joi.string().allow('', null).optional(),
        channel: Joi.string().valid('CARD', 'UPI', 'AMEX', 'OLD_GOLD').required(),
        grossAmount: Joi.number().min(0).required(),
        mdrFee: Joi.number().min(0).default(0),
        netSettledAmount: Joi.number().min(0).optional(),
        referenceNo: Joi.string().allow('', null).max(120).optional(),
        status: Joi.string().valid('PENDING', 'SETTLED').default('SETTLED'),
        notes: Joi.string().allow('', null).max(500).optional()
    })
};

const createBankAccount = {
    body: Joi.object({
        bankName: Joi.string().min(2).max(120).required(),
        accountHolder: Joi.string().min(2).max(120).required(),
        accountNumber: Joi.string().min(4).max(40).required(),
        ifscCode: Joi.string().allow('', null).max(20).optional(),
        branchName: Joi.string().allow('', null).max(120).optional(),
        storeId: Joi.string().allow('', null).optional(),
        isActive: Joi.boolean().default(true)
    })
};

const updateBankAccount = {
    body: Joi.object({
        bankName: Joi.string().min(2).max(120).optional(),
        accountHolder: Joi.string().min(2).max(120).optional(),
        accountNumber: Joi.string().min(4).max(40).optional(),
        ifscCode: Joi.string().allow('', null).max(20).optional(),
        branchName: Joi.string().allow('', null).max(120).optional(),
        storeId: Joi.string().allow('', null).optional(),
        isActive: Joi.boolean().optional()
    })
};

const createBankCashDrop = {
    body: Joi.object({
        storeId: Joi.string().allow('', null).optional(),
        bankAccountId: Joi.string().required(),
        amount: Joi.number().positive().required(),
        date: Joi.string().allow('', null).optional(),
        referenceNo: Joi.string().allow('', null).max(120).optional(),
        notes: Joi.string().allow('', null).max(500).optional()
    })
};

module.exports = {
    openCashRegister,
    closeCashRegister,
    reopenCashRegister,
    createExpense,
    updateExpense,
    cashMovement,
    recordSettlement,
    createBankAccount,
    updateBankAccount,
    createBankCashDrop
};
