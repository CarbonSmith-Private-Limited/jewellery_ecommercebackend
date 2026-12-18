const express = require('express');
const router = express.Router();
const controller = require('./cashFlow.controller');
const validation = require('./cashFlow.validation');
const { authenticate } = require('../../middlewares/auth.middleware');
const { checkAnyPermission } = require('../../middlewares/rbac.middleware');
const validate = require('../../middlewares/validate.middleware');
const { PERMISSIONS } = require('../../utils/constants');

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
router.delete('/expenses/:id', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_OVERRIDE_BILL, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.deleteExpense);
router.post('/movements', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.cashMovement), controller.recordMovement);

// Settlement Reports (card, upi, amex, old_gold) & Settlement Reconciliation
router.get('/settlements/:channel', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), controller.getSettlement);
router.post('/settlements', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.recordSettlement), controller.recordSettlement);

// Bank Master (Admin / SuperAdmin) & Cash-to-Bank Drops (Employee / Manager / Admin / SuperAdmin)
router.get('/banks', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS, PERMISSIONS.CONFIGURE_GLOBAL_SETTINGS]), controller.listBanks);
router.post('/banks', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.CONFIGURE_GLOBAL_SETTINGS, PERMISSIONS.VIEW_GLOBAL_REPORTS]), validate(validation.createBankAccount), controller.createBank);
router.patch('/banks/:id', checkAnyPermission([PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.CONFIGURE_GLOBAL_SETTINGS, PERMISSIONS.VIEW_GLOBAL_REPORTS]), validate(validation.updateBankAccount), controller.updateBank);
router.post('/bank-drops', checkAnyPermission([PERMISSIONS.POS_BILLING, PERMISSIONS.VIEW_FINANCIAL_REPORTS, PERMISSIONS.VIEW_STORE_REPORTS, PERMISSIONS.POS_VIEW_CASH_REPORTS]), validate(validation.createBankCashDrop), controller.createBankCashDrop);

module.exports = router;
