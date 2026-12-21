const express = require('express');
const router = express.Router();
const controller = require('./cashFlow.controller');
const validation = require('./cashFlow.validation');
const { authenticate } = require('../../middlewares/auth.middleware');
const { checkAnyPermission } = require('../../middlewares/rbac.middleware');
const validate = require('../../middlewares/validate.middleware');
const { PERMISSIONS, USER_ROLES } = require('../../utils/constants');
const ApiError = require('../../utils/ApiError');

const requireSuperAdmin = (req, res, next) => {
    if (!req.user || req.user.role !== USER_ROLES.SUPER_ADMIN) {
        return next(ApiError.forbidden('Only Super Admin can add, edit, or remove bank accounts.'));
    }
    return next();
};

router.use(authenticate);

// Live Cash Flow Summary & Downloadable Report (Daily / Monthly / Date Range)
router.get('/summary', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.getSummary);
router.get('/report', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.getReport);

// Cash Opening, Closing & Reopen
router.post('/open', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.openCashRegister), controller.openRegister);
router.post('/close', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.closeCashRegister), controller.closeRegister);
router.post('/reopen', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_OVERRIDE_BILL]), validate(validation.reopenCashRegister), controller.reopenRegister);

// Daily Expenses & Cash Drawer Movements
router.post('/expenses', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.createExpense), controller.createExpense);
router.patch('/expenses/:id', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_OVERRIDE_BILL, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.updateExpense), controller.updateExpense);
router.delete('/expenses/:id', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_OVERRIDE_BILL, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.deleteExpense);
router.post('/movements', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.cashMovement), controller.recordMovement);

// Cash Flow Audit Trail (Super Admin: ALL stores; Store Manager: own store only)
router.get('/audit', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_OVERRIDE_BILL, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.getAuditLogs);

// Settlement Reports (card, upi, amex, old_gold) & Settlement Reconciliation
router.get('/settlements/:channel', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.getSettlement);
router.post('/settlements', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.recordSettlement), controller.recordSettlement);

// Bank Master (Read: Staff/Admin/SuperAdmin; Add/Edit/Remove: SUPER_ADMIN ONLY) & Cash-to-Bank Drops
router.get('/banks', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS, PERMISSIONS.CONFIGURE_GLOBAL_SETTINGS]), controller.listBanks);
router.post('/banks', requireSuperAdmin, validate(validation.createBankAccount), controller.createBank);
router.patch('/banks/:id', requireSuperAdmin, validate(validation.updateBankAccount), controller.updateBank);
router.delete('/banks/:id', requireSuperAdmin, controller.deleteBank);
router.post('/bank-drops', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.createBankCashDrop), controller.createBankDrop);

module.exports = router;
