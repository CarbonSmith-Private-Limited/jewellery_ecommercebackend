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

module.exports = {
    openCashRegister,
    closeCashRegister,
    reopenCashRegister,
    createExpense,
    cashMovement,
    recordSettlement
};
