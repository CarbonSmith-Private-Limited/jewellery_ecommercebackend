const { asyncHandler } = require('../../middlewares/error.middleware');
const ApiResponse = require('../../utils/ApiResponse');
const cashFlowService = require('./cashFlow.service');

const getSummary = asyncHandler(async (req, res) => {
    const storeId = req.query.storeId || req.headers['x-shop-id'] || null;
    const allStores = req.query.allStores === 'true';
    const data = await cashFlowService.getCashFlowSummary({
        storeId,
        allStores,
        date: req.query.date,
        startDate: req.query.startDate,
        endDate: req.query.endDate
    });
    ApiResponse.success(data, 'Cash flow summary fetched').send(res);
});

const getReport = asyncHandler(async (req, res) => {
    const storeId = req.query.storeId || req.headers['x-shop-id'] || null;
    const allStores = req.query.allStores === 'true';
    const data = await cashFlowService.getCashFlowReport({
        storeId,
        allStores,
        mode: req.query.mode || 'range',
        date: req.query.date,
        month: req.query.month,
        startDate: req.query.startDate,
        endDate: req.query.endDate
    });
    ApiResponse.success(data, 'Cash flow report generated').send(res);
});

const openRegister = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const reg = await cashFlowService.openCashRegister(req.body, req.user, headerShopId);
    ApiResponse.created(reg, 'Cash register opened for the day').send(res);
});

const closeRegister = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const reg = await cashFlowService.closeCashRegister(req.body, req.user, headerShopId);
    ApiResponse.success(reg, 'Cash register closed successfully').send(res);
});

const reopenRegister = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const reg = await cashFlowService.reopenCashRegister(req.body, req.user, headerShopId);
    ApiResponse.success(reg, 'Cash register reopened').send(res);
});

const createExpense = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const exp = await cashFlowService.createDailyExpense(req.body, req.user, headerShopId);
    ApiResponse.created(exp, 'Daily expense recorded').send(res);
});

const deleteExpense = asyncHandler(async (req, res) => {
    const resDel = await cashFlowService.deleteDailyExpense(req.params.id, req.user);
    ApiResponse.success(resDel, 'Expense deleted').send(res);
});

const recordMovement = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const mov = await cashFlowService.recordCashMovement(req.body, req.user, headerShopId);
    ApiResponse.created(mov, 'Cash movement recorded').send(res);
});

const getSettlement = asyncHandler(async (req, res) => {
    const storeId = req.query.storeId || req.headers['x-shop-id'] || null;
    const allStores = req.query.allStores === 'true';
    const data = await cashFlowService.getSettlementReport(req.params.channel, {
        storeId,
        allStores,
        startDate: req.query.startDate || req.query.date,
        endDate: req.query.endDate || req.query.date
    });
    ApiResponse.success(data, `${req.params.channel.toUpperCase()} settlement report fetched`).send(res);
});

const recordSettlement = asyncHandler(async (req, res) => {
    const headerShopId = req.headers['x-shop-id'] || null;
    const rec = await cashFlowService.recordSettlement(req.body, req.user, headerShopId);
    ApiResponse.created(rec, 'Settlement batch recorded').send(res);
});

module.exports = {
    getSummary,
    getReport,
    openRegister,
    closeRegister,
    reopenRegister,
    createExpense,
    deleteExpense,
    recordMovement,
    getSettlement,
    recordSettlement
};
