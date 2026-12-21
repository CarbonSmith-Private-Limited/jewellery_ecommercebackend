const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// Lightweight exact Decimal shim ONLY if @prisma/client is not installed locally
class SimpleDecimal {
    constructor(val) {
        this.n = Number(val || 0);
        if (Number.isNaN(this.n)) this.n = 0;
    }
    plus(other) { return new SimpleDecimal(this.n + new SimpleDecimal(other).n); }
    minus(other) { return new SimpleDecimal(this.n - new SimpleDecimal(other).n); }
    times(other) { return new SimpleDecimal(this.n * new SimpleDecimal(other).n); }
    dividedBy(other) {
        const d = new SimpleDecimal(other).n;
        return new SimpleDecimal(d === 0 ? 0 : this.n / d);
    }
    gt(other) { return this.n > new SimpleDecimal(other).n; }
    gte(other) { return this.n >= new SimpleDecimal(other).n; }
    lt(other) { return this.n < new SimpleDecimal(other).n; }
    lte(other) { return this.n <= new SimpleDecimal(other).n; }
    eq(other) { return Math.abs(this.n - new SimpleDecimal(other).n) < 1e-9; }
    toNumber() { return this.n; }
    toFixed(dp = 2) {
        const factor = Math.pow(10, dp);
        return (Math.round((this.n + Number.EPSILON) * factor) / factor).toFixed(dp);
    }
    toString() { return String(this.n); }
    static max(a, b) {
        const da = new SimpleDecimal(a);
        const db = new SimpleDecimal(b);
        return da.n >= db.n ? da : db;
    }
    static min(a, b) {
        const da = new SimpleDecimal(a);
        const db = new SimpleDecimal(b);
        return da.n <= db.n ? da : db;
    }
}

// Create an in-memory transactional mock DB + intercept missing npm packages when node_modules is absent
function createMemoryDB() {
    const db = {
        seq: { ret: 0, cm: 0, rep: 0, inv: 10, audit: 0, ledger: 0, red: 0 },
        stores: [
            { id: 'store-pune', shop_id: 'CS-PUNE', name: 'Pune Flagship', city: 'Pune', state: 'Maharashtra', address: 'MG Road', phone: '9000000001' },
            { id: 'store-mum', shop_id: 'CS-MUM', name: 'Mumbai Bandra', city: 'Mumbai', state: 'Maharashtra', address: 'Hill Road', phone: '9000000002' }
        ],
        users: [
            { id: 'cust-1', name: 'Aarav Mehta', phone: '9876543210', email: 'aarav@test.com', role: 'user', isActive: true, loyaltyPoints: 200, outstandingBalance: 0 },
            { id: 'cust-2', name: 'Priya Shah', phone: '9876543211', email: 'priya@test.com', role: 'user', isActive: true, loyaltyPoints: 50, outstandingBalance: 0 },
            { id: 'staff-1', name: 'Sales Staff', phone: '9111111111', role: 'sales_staff', isActive: true },
            { id: 'mgr-1', name: 'Store Manager', phone: '9222222222', email: 'mgr@test.com', role: 'store_manager', isActive: true }
        ],
        products: [
            { id: 'prod-22k', sku: 'SKU-22K-RING', tagId: 'TAG-1', name: '22K Gold Ring', stock: 0, status: 'sold', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 500, makingChargeType: 'per_gram', discount: 0, metalDetails: { metalType: 'Gold', purity: '22K', grossWeight: 10, netWeight: 10 }, stoneDetails: [] },
            { id: 'prod-18k', sku: 'SKU-18K-CHAIN', tagId: 'TAG-2', name: '18K Gold Chain', stock: 0, status: 'sold', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 600, makingChargeType: 'per_gram', discount: 0, metalDetails: { metalType: 'Gold', purity: '18K', grossWeight: 10, netWeight: 10 }, stoneDetails: [] },
            { id: 'prod-14k', sku: 'SKU-14K-PEND', tagId: 'TAG-3', name: '14K Gold Pendant', stock: 0, status: 'sold', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 400, makingChargeType: 'per_gram', discount: 0, metalDetails: { metalType: 'Gold', purity: '14K', grossWeight: 5, netWeight: 5 }, stoneDetails: [] },
            { id: 'prod-dia', sku: 'SKU-DIA-SOL', tagId: 'TAG-4', name: 'Solitaire Diamond Ring', stock: 0, status: 'sold', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 8000, makingChargeType: 'fixed', discount: 0, metalDetails: null, stoneDetails: [{ stoneType: 'Diamond', carat: '1.500', netWeight: 0.3, cut: 'VVS', color: 'EF', clarity: 'VVS1' }] },
            { id: 'prod-mix', sku: 'SKU-MIX-NECK', tagId: 'TAG-5', name: '18K Gold & Diamond Necklace', stock: 0, status: 'sold', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 12000, makingChargeType: 'fixed', discount: 0, metalDetails: { metalType: 'Gold', purity: '18K', grossWeight: 11, netWeight: 10 }, stoneDetails: [{ stoneType: 'Diamond', carat: '2.000', netWeight: 0.4 }] },
            { id: 'prod-new-22k', sku: 'SKU-NEW-22K', tagId: 'TAG-6', name: 'New 22K Necklace', stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 500, makingChargeType: 'per_gram', discount: 0, metalDetails: { metalType: 'Gold', purity: '22K', grossWeight: 12, netWeight: 12 }, stoneDetails: [] },
            { id: 'prod-new-dia', sku: 'SKU-NEW-DIA', tagId: 'TAG-7', name: 'New Diamond Studs', stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 5000, makingChargeType: 'fixed', discount: 0, metalDetails: null, stoneDetails: [{ stoneType: 'Diamond', carat: '1.000', netWeight: 0.2, cut: 'All', color: 'All', clarity: 'All' }] },
            { id: 'prod-18k-ring', sku: 'SKU-18K-GD-RING', tagId: 'TAG-8', name: '18K Gold & Diamond Ring', stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 6000, makingChargeType: 'fixed', discount: 0, metalDetails: { metalType: 'Gold', purity: '18K', grossWeight: 5.000, netWeight: 4.850 }, stoneDetails: [{ stoneType: 'Diamond', carat: '0.750', netWeight: 0.150, cut: 'All', color: 'All', clarity: 'All' }] },
            { id: 'prod-new-18k-ring', sku: 'SKU-NEW-18K-GD-RING', tagId: 'TAG-9', name: 'New 18K Gold & Diamond Ring', stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0, makingCharges: 8000, makingChargeType: 'fixed', discount: 0, metalDetails: { metalType: 'Gold', purity: '18K', grossWeight: 6.200, netWeight: 6.000 }, stoneDetails: [{ stoneType: 'Diamond', carat: '1.000', netWeight: 0.200, cut: 'All', color: 'All', clarity: 'All' }] }
        ],
        goldRates: [
            // Current market rates (intentionally HIGHER than original billing rates!)
            { id: 'gr-22k', metal: 'gold', purity: '22K', ratePerGram: 8200, effectiveDate: new Date(), createdAt: new Date() },
            { id: 'gr-18k', metal: 'gold', purity: '18K', ratePerGram: 6709, effectiveDate: new Date(), createdAt: new Date() },
            { id: 'gr-14k', metal: 'gold', purity: '14K', ratePerGram: 5218, effectiveDate: new Date(), createdAt: new Date() }
        ],
        diamondRates: [
            { id: 'dr-1', cut: 'All', color: 'All', clarity: 'All', ratePerCarat: 65000, effectiveDate: new Date() }
        ],
        posOrders: [],
        posOrderItems: [],
        orders: [],
        orderItems: [],
        salesReturns: [],
        salesReturnItems: [],
        creditMemos: [],
        creditMemoRedemptions: [],
        returnPolicyConfigs: [],
        inventoryBalances: [],
        customerLedgers: [],
        repairs: [],
        audits: []
    };

    const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000);

    // Seed diverse invoices covering all 17 scenarios
    // Invoice 1: Day 3, 22K Gold Ring (10g @ ₹7,000/g + ₹5,000 making + 3% GST = ₹77,250)
    db.posOrders.push({
        id: 'pos-1', orderNumber: 'CS-INV-001', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 75000, taxTotal: 2250, discountTotal: 0, grandTotal: 77250,
        cashPaid: 77250, cardPaid: 0, upiPaid: 0, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(3), updatedAt: daysAgo(3)
    });
    db.posOrderItems.push({
        id: 'poi-1', posOrderId: 'pos-1', productId: 'prod-22k', quantity: 1,
        unitPrice: 77250, metalRate: 7000, discount: 0, taxAmount: 2250, totalPrice: 77250,
        metalType: 'Gold', purity: '22K', grossWeight: 10, netWeight: 10, stoneWeight: 0,
        billingMetalRate: 7000, metalValue: 70000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 5000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Invoice 2: Day 7 (exact boundary), Multi-Purity 14K + 18K + 22K with qty=3 on 22K
    db.posOrders.push({
        id: 'pos-2', orderNumber: 'CS-INV-002', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 158000, taxTotal: 4740, discountTotal: 2000, grandTotal: 160680,
        cashPaid: 0, cardPaid: 160680, upiPaid: 0, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(7), updatedAt: daysAgo(7)
    });
    db.posOrderItems.push(
        {
            id: 'poi-2a', posOrderId: 'pos-2', productId: 'prod-14k', quantity: 1,
            unitPrice: 25235, metalRate: 4500, discount: 0, taxAmount: 735, totalPrice: 25235,
            metalType: 'Gold', purity: '14K', grossWeight: 5, netWeight: 5, stoneWeight: 0,
            billingMetalRate: 4500, metalValue: 22500, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
            makingCharges: 2000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 500, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
        },
        {
            id: 'poi-2b', posOrderId: 'pos-2', productId: 'prod-18k', quantity: 1,
            unitPrice: 65920, metalRate: 5800, discount: 0, taxAmount: 1920, totalPrice: 65920,
            metalType: 'Gold', purity: '18K', grossWeight: 10, netWeight: 10, stoneWeight: 0,
            billingMetalRate: 5800, metalValue: 58000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
            makingCharges: 6000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 1000, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
        },
        {
            id: 'poi-2c', posOrderId: 'pos-2', productId: 'prod-22k', quantity: 3,
            unitPrice: 23175, metalRate: 7100, discount: 0, taxAmount: 2025, totalPrice: 69525,
            metalType: 'Gold', purity: '22K', grossWeight: 9, netWeight: 9, stoneWeight: 0,
            billingMetalRate: 7100, metalValue: 63900, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
            makingCharges: 4500, makingDiscount: 900, additionalCharges: 0, invoiceDiscountShare: 500, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
        }
    );

    // Invoice 3: Day 10 (expired > 7 days)
    db.posOrders.push({
        id: 'pos-3', orderNumber: 'CS-INV-003', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 75000, taxTotal: 2250, discountTotal: 0, grandTotal: 77250,
        cashPaid: 77250, cardPaid: 0, upiPaid: 0, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(10), updatedAt: daysAgo(10)
    });
    db.posOrderItems.push({
        id: 'poi-3', posOrderId: 'pos-3', productId: 'prod-22k', quantity: 1,
        unitPrice: 77250, metalRate: 6800, discount: 0, taxAmount: 2250, totalPrice: 77250,
        metalType: 'Gold', purity: '22K', grossWeight: 10, netWeight: 10, stoneWeight: 0,
        billingMetalRate: 6800, metalValue: 68000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 7000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Invoice 4: Cancelled invoice
    db.posOrders.push({
        id: 'pos-4', orderNumber: 'CS-INV-004', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 10000, taxTotal: 300, discountTotal: 0, grandTotal: 10300,
        status: 'cancelled', createdAt: daysAgo(1), updatedAt: daysAgo(1)
    });

    // Invoice 5: Day 2, Mixed 18K Gold + Diamond + Additional Charges + Scheme 40% Diamond Disc
    db.posOrders.push({
        id: 'pos-5', orderNumber: 'CS-INV-005', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 141200, taxTotal: 4236, discountTotal: 0, grandTotal: 145436,
        cashPaid: 0, cardPaid: 0, upiPaid: 145436, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(2), updatedAt: daysAgo(2)
    });
    db.posOrderItems.push({
        id: 'poi-5', posOrderId: 'pos-5', productId: 'prod-mix', quantity: 1,
        unitPrice: 145436, metalRate: 5900, discount: 0, taxAmount: 4236, totalPrice: 145436,
        metalType: 'Gold', purity: '18K', grossWeight: 11, netWeight: 10, stoneWeight: 0.4,
        billingMetalRate: 5900, metalValue: 59000, diamondCarat: 2.0, diamondValue: 72000, otherStoneValue: 2000,
        makingCharges: 12000, makingDiscount: 4800, additionalCharges: 1000, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Invoice 6: Day 4, Online Delivered & Paid Diamond-Only Ring
    db.orders.push({
        id: 'ord-6', orderNumber: 'CS-INV-006', userId: 'cust-1',
        subTotal: 83000, taxTotal: 2490, discountTotal: 0, grandTotal: 85490,
        paymentStatus: 'COMPLETED', paymentMethod: 'RAZORPAY', razorpayPaymentId: 'pay_rzp_123',
        orderStatus: 'delivered', createdAt: daysAgo(4), updatedAt: daysAgo(4)
    });
    db.orderItems.push({
        id: 'oi-6', orderId: 'ord-6', productId: 'prod-dia', quantity: 1,
        unitPrice: 85490, totalPrice: 85490,
        metalType: null, purity: null, grossWeight: 0, netWeight: 0, stoneWeight: 0.3,
        billingMetalRate: 0, metalValue: 0, diamondCarat: 1.5, diamondValue: 75000, otherStoneValue: 0,
        makingCharges: 8000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3, taxAmount: 2490,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Invoice 7: Day 0 (Purchase Date), Fractional Gold Weight 10.000g (for 4g + 6g split partial weight returns)
    db.posOrders.push({
        id: 'pos-7', orderNumber: 'CS-INV-007', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 75000, taxTotal: 2250, discountTotal: 0, grandTotal: 77250,
        cashPaid: 77250, cardPaid: 0, upiPaid: 0, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(0), updatedAt: daysAgo(0)
    });
    db.posOrderItems.push({
        id: 'poi-7', posOrderId: 'pos-7', productId: 'prod-22k', quantity: 1,
        unitPrice: 77250, metalRate: 7000, discount: 0, taxAmount: 2250, totalPrice: 77250,
        metalType: 'Gold', purity: '22K', grossWeight: 10, netWeight: 10, stoneWeight: 0,
        billingMetalRate: 7000, metalValue: 70000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 5000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Invoice 8: 18K Gold (4.850g @ ₹5,800/g = ₹28,130) + Diamond (0.750ct = ₹45,000) + Making (₹6,000) + 3% GST = ₹81,503.90
    db.posOrders.push({
        id: 'pos-8', orderNumber: 'CS-INV-008', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 79130, taxTotal: 2373.90, discountTotal: 0, grandTotal: 81503.90,
        cashPaid: 81503.90, cardPaid: 0, upiPaid: 0, creditUsed: 0,
        status: 'completed', notes: '', createdAt: daysAgo(2), updatedAt: daysAgo(2)
    });
    db.posOrderItems.push({
        id: 'poi-8', posOrderId: 'pos-8', productId: 'prod-18k-ring', quantity: 1,
        unitPrice: 81503.90, metalRate: 5800, discount: 0, taxAmount: 2373.90, totalPrice: 81503.90,
        metalType: 'Gold', purity: '18K', grossWeight: 5.000, netWeight: 4.850, stoneWeight: 0.150,
        billingMetalRate: 5800, metalValue: 28130, diamondCarat: 0.750, diamondValue: 45000, otherStoneValue: 0,
        makingCharges: 6000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Existing ADVANCE rate-locked memo (Regression check)
    db.creditMemos.push({
        id: 'cm-adv-1', memoId: 'CS-CM-001', customerId: 'cust-1', shopId: 'CS-PUNE',
        originalAmount: 35000, balance: 35000, status: 'active', paymentMethod: 'cash',
        memoCategory: 'ADVANCE', isRateLocked: true, referencePurity: '22K',
        lockedGoldRate: 7000, lockedGrams: 10, remainingGrams: 10, lockedPureGrams: 9.1667, remainingPureGrams: 9.1667,
        goldCreditBalance: 0, diamondCreditBalance: 0, makingCreditBalance: 0, taxCreditBalance: 0,
        redeemableOnGold: true, redeemableOnDiamond: true,
        createdAt: daysAgo(5)
    });

    const matchWhere = (row, where = {}) => {
        for (const [k, v] of Object.entries(where)) {
            if (v === undefined) continue;
            if (k === 'OR') {
                if (!v.some(sub => matchWhere(row, sub))) return false;
                continue;
            }
            if (k === 'AND') {
                if (!v.every(sub => matchWhere(row, sub))) return false;
                continue;
            }
            if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
                if ('equals' in v) {
                    const rv = row[k];
                    if (v.mode === 'insensitive') {
                        if (String(rv || '').toLowerCase() !== String(v.equals || '').toLowerCase()) return false;
                    } else if (rv !== v.equals) return false;
                }
                if ('in' in v && !v.in.includes(row[k])) return false;
                if ('not' in v && row[k] === v.not) return false;
                if ('notIn' in v && v.notIn.includes(row[k])) return false;
                if ('startsWith' in v && !String(row[k] || '').startsWith(v.startsWith)) return false;
                if ('contains' in v && !String(row[k] || '').toLowerCase().includes(String(v.contains).toLowerCase())) return false;
                if ('gte' in v && new Date(row[k]) < new Date(v.gte)) return false;
                if ('lte' in v && new Date(row[k]) > new Date(v.lte)) return false;
                if ('gt' in v && Number(row[k]) <= Number(v.gt)) return false;
                continue;
            }
            if (row[k] !== v) return false;
        }
        return true;
    };

    const hydratePosOrder = (o) => ({
        ...o,
        store: db.stores.find(s => s.id === o.storeId) || null,
        customer: db.users.find(u => u.id === o.customerId) || null,
        items: db.posOrderItems.filter(i => i.posOrderId === o.id).map(i => ({ ...i, product: db.products.find(p => p.id === i.productId) || null })),
        salesReturns: db.salesReturns.filter(r => r.posOrderId === o.id).map(r => ({ ...r, creditMemo: db.creditMemos.find(m => m.id === r.creditMemoId) || null })),
        schemeRedemptions: []
    });

    const hydrateOnlineOrder = (o) => ({
        ...o,
        user: db.users.find(u => u.id === o.userId) || null,
        items: db.orderItems.filter(i => i.orderId === o.id).map(i => ({ ...i, product: db.products.find(p => p.id === i.productId) || null })),
        salesReturns: db.salesReturns.filter(r => r.onlineOrderId === o.id).map(r => ({ ...r, creditMemo: db.creditMemos.find(m => m.id === r.creditMemoId) || null }))
    });

    const hydrateReturn = (r) => ({
        ...r,
        customer: db.users.find(u => u.id === r.customerId) || null,
        processedStore: db.stores.find(s => s.id === r.processedStoreId) || null,
        originalStore: db.stores.find(s => s.id === r.originalStoreId) || null,
        posOrder: r.posOrderId ? hydratePosOrder(db.posOrders.find(o => o.id === r.posOrderId)) : null,
        onlineOrder: r.onlineOrderId ? hydrateOnlineOrder(db.orders.find(o => o.id === r.onlineOrderId)) : null,
        creditMemo: db.creditMemos.find(m => m.id === r.creditMemoId) || null,
        approvedBy: r.approvedById ? db.users.find(u => u.id === r.approvedById) : null,
        items: db.salesReturnItems.filter(it => it.salesReturnId === r.id).map(it => ({ ...it, product: db.products.find(p => p.id === it.productId) || null }))
    });

    const prismaMock = {
        $transaction: async (fn) => await fn(prismaMock),
        $queryRaw: async () => [],
        $executeRaw: async (strings, ...vals) => {
            // Supports atomic inventoryRestored guard: UPDATE "SalesReturnItem" SET "inventoryRestored" = true WHERE id = $1 AND "inventoryRestored" = false
            const id = vals[0];
            const item = db.salesReturnItems.find(i => i.id === id && i.inventoryRestored === false);
            if (!item) return 0;
            item.inventoryRestored = true;
            return 1;
        },
        store: {
            findFirst: async ({ where }) => db.stores.find(s => matchWhere(s, where)) || null,
            findUnique: async ({ where }) => db.stores.find(s => matchWhere(s, where)) || null
        },
        user: {
            findUnique: async ({ where }) => db.users.find(u => matchWhere(u, where)) || null,
            findFirst: async ({ where }) => db.users.find(u => matchWhere(u, where)) || null,
            update: async ({ where, data }) => {
                const u = db.users.find(x => matchWhere(x, where));
                if (u) Object.assign(u, data);
                return u;
            }
        },
        product: {
            findFirst: async ({ where }) => db.products.find(p => matchWhere(p, where)) || null,
            findUnique: async ({ where }) => db.products.find(p => matchWhere(p, where)) || null,
            update: async ({ where, data }) => {
                const p = db.products.find(x => matchWhere(x, where));
                if (p) Object.assign(p, data);
                return p;
            }
        },
        goldRate: {
            findFirst: async ({ where }) => db.goldRates.find(g => matchWhere(g, where)) || null
        },
        diamondRate: {
            findFirst: async ({ where }) => db.diamondRates.find(d => matchWhere(d, where)) || null
        },
        returnPolicyConfig: {
            findUnique: async ({ where }) => db.returnPolicyConfigs.find(p => matchWhere(p, where)) || null,
            findFirst: async ({ where }) => db.returnPolicyConfigs.find(p => matchWhere(p, where)) || null,
            upsert: async ({ where, create, update }) => {
                let row = db.returnPolicyConfigs.find(p => matchWhere(p, where));
                if (row) Object.assign(row, update);
                else { row = { id: `pol-${db.returnPolicyConfigs.length + 1}`, ...create }; db.returnPolicyConfigs.push(row); }
                return row;
            },
            create: async ({ data }) => { const row = { id: `pol-${db.returnPolicyConfigs.length + 1}`, ...data }; db.returnPolicyConfigs.push(row); return row; },
            update: async ({ where, data }) => { const row = db.returnPolicyConfigs.find(p => matchWhere(p, where)); Object.assign(row, data); return row; }
        },
        pOSOrder: {
            findMany: async ({ where } = {}) => db.posOrders.filter(o => matchWhere(o, where)).map(hydratePosOrder),
            findFirst: async ({ where }) => {
                const o = db.posOrders.find(x => matchWhere(x, where));
                return o ? hydratePosOrder(o) : null;
            },
            findUnique: async ({ where }) => {
                const o = db.posOrders.find(x => matchWhere(x, where));
                return o ? hydratePosOrder(o) : null;
            },
            create: async ({ data }) => {
                const id = `pos-${++db.seq.inv}`;
                const { items, ...rest } = data;
                const order = { id, createdAt: new Date(), updatedAt: new Date(), ...rest };
                db.posOrders.push(order);
                if (items?.create) {
                    for (const it of items.create) {
                        db.posOrderItems.push({
                            id: `poi-${db.posOrderItems.length + 1}`,
                            posOrderId: id,
                            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0,
                            ...it
                        });
                    }
                }
                return hydratePosOrder(order);
            },
            update: async ({ where, data }) => {
                const o = db.posOrders.find(x => matchWhere(x, where));
                if (o) Object.assign(o, data);
                return o ? hydratePosOrder(o) : null;
            },
            delete: async ({ where }) => {
                const idx = db.posOrders.findIndex(x => matchWhere(x, where));
                if (idx >= 0) return db.posOrders.splice(idx, 1)[0];
                return null;
            },
            aggregate: async ({ where }) => {
                const rows = db.posOrders.filter(o => matchWhere(o, where));
                return {
                    _sum: {
                        grandTotal: rows.reduce((s, r) => s + Number(r.grandTotal || 0), 0),
                        subTotal: rows.reduce((s, r) => s + Number(r.subTotal || 0), 0),
                        taxTotal: rows.reduce((s, r) => s + Number(r.taxTotal || 0), 0)
                    },
                    _count: { id: rows.length }
                };
            }
        },
        pOSOrderItem: {
            findMany: async ({ where }) => db.posOrderItems.filter(i => matchWhere(i, where)),
            update: async ({ where, data }) => {
                const it = db.posOrderItems.find(x => matchWhere(x, where));
                for (const [k, v] of Object.entries(data)) {
                    if (v && typeof v === 'object' && 'increment' in v) it[k] = Number(it[k] || 0) + Number(v.increment);
                    else if (v && typeof v === 'object' && 'decrement' in v) it[k] = Number(it[k] || 0) - Number(v.decrement);
                    else it[k] = v;
                }
                return it;
            },
            deleteMany: async ({ where }) => {
                db.posOrderItems = db.posOrderItems.filter(i => !matchWhere(i, where));
                return { count: 1 };
            }
        },
        order: {
            findMany: async ({ where } = {}) => db.orders.filter(o => matchWhere(o, where)).map(hydrateOnlineOrder),
            findUnique: async ({ where }) => {
                const o = db.orders.find(x => matchWhere(x, where));
                return o ? hydrateOnlineOrder(o) : null;
            },
            findFirst: async ({ where }) => {
                const o = db.orders.find(x => matchWhere(x, where));
                return o ? hydrateOnlineOrder(o) : null;
            },
            delete: async ({ where }) => {
                const idx = db.orders.findIndex(x => matchWhere(x, where));
                if (idx >= 0) return db.orders.splice(idx, 1)[0];
                return null;
            },
            update: async ({ where, data }) => {
                const o = db.orders.find(x => matchWhere(x, where));
                if (o) Object.assign(o, data);
                return o;
            }
        },
        orderItem: {
            findMany: async ({ where }) => db.orderItems.filter(i => matchWhere(i, where)),
            update: async ({ where, data }) => {
                const it = db.orderItems.find(x => matchWhere(x, where));
                for (const [k, v] of Object.entries(data)) {
                    if (v && typeof v === 'object' && 'increment' in v) it[k] = Number(it[k] || 0) + Number(v.increment);
                    else if (v && typeof v === 'object' && 'decrement' in v) it[k] = Number(it[k] || 0) - Number(v.decrement);
                    else it[k] = v;
                }
                return it;
            }
        },
        salesReturn: {
            findMany: async ({ where } = {}) => db.salesReturns.filter(r => matchWhere(r, where)).map(hydrateReturn),
            findUnique: async ({ where }) => {
                const r = db.salesReturns.find(x => matchWhere(x, where));
                return r ? hydrateReturn(r) : null;
            },
            findFirst: async ({ where }) => {
                const r = db.salesReturns.find(x => matchWhere(x, where));
                return r ? hydrateReturn(r) : null;
            },
            count: async ({ where }) => db.salesReturns.filter(r => matchWhere(r, where)).length,
            aggregate: async ({ where }) => {
                const rows = db.salesReturns.filter(r => matchWhere(r, where));
                return {
                    _sum: {
                        totalCreditAmount: rows.reduce((s, r) => s + Number(r.totalCreditAmount || 0), 0),
                        goldCreditAmount: rows.reduce((s, r) => s + Number(r.goldCreditAmount || 0), 0),
                        diamondCreditAmount: rows.reduce((s, r) => s + Number(r.diamondCreditAmount || 0), 0),
                        makingCreditAmount: rows.reduce((s, r) => s + Number(r.makingCreditAmount || 0), 0),
                        taxAdjustmentAmount: rows.reduce((s, r) => s + Number(r.taxAdjustmentAmount || 0), 0),
                        cgstAdjustment: rows.reduce((s, r) => s + Number(r.cgstAdjustment || 0), 0),
                        sgstAdjustment: rows.reduce((s, r) => s + Number(r.sgstAdjustment || 0), 0),
                        igstAdjustment: 0
                    },
                    _count: { id: rows.length }
                };
            },
            create: async ({ data }) => {
                const id = `sr-${++db.seq.ret}`;
                const { items, ...rest } = data;
                const row = { id, createdAt: new Date(), updatedAt: new Date(), ...rest };
                db.salesReturns.push(row);
                for (const it of (items?.create || [])) {
                    db.salesReturnItems.push({ id: `sri-${db.salesReturnItems.length + 1}`, salesReturnId: id, ...it });
                }
                return hydrateReturn(row);
            },
            update: async ({ where, data }) => {
                const r = db.salesReturns.find(x => matchWhere(x, where));
                if (r) Object.assign(r, data);
                return r ? hydrateReturn(r) : null;
            }
        },
        salesReturnItem: {
            findMany: async ({ where }) => db.salesReturnItems.filter(i => matchWhere(i, where)),
            update: async ({ where, data }) => {
                const it = db.salesReturnItems.find(x => matchWhere(x, where));
                if (it) Object.assign(it, data);
                return it;
            }
        },
        creditMemo: {
            findMany: async ({ where, orderBy } = {}) => {
                const list = db.creditMemos.filter(m => matchWhere(m, where));
                if (orderBy?.createdAt) {
                    const dir = orderBy.createdAt === 'desc' ? -1 : 1;
                    return [...list].sort((a, b) => dir * (new Date(a.createdAt) - new Date(b.createdAt)));
                }
                return list;
            },
            findUnique: async ({ where }) => db.creditMemos.find(m => matchWhere(m, where)) || null,
            findFirst: async ({ where }) => {
                const m = db.creditMemos.find(x => matchWhere(x, where));
                return m ? { ...m, customer: db.users.find(u => u.id === m.customerId) || null } : null;
            },
            create: async ({ data }) => {
                const id = `cm-${++db.seq.cm}`;
                const row = { id, createdAt: new Date(), updatedAt: new Date(), version: 0, ...data };
                db.creditMemos.push(row);
                return row;
            },
            update: async ({ where, data }) => {
                const m = db.creditMemos.find(x => matchWhere(x, where));
                for (const [k, v] of Object.entries(data)) {
                    if (v && typeof v === 'object' && 'increment' in v) m[k] = Number(m[k] || 0) + Number(v.increment);
                    else m[k] = v;
                }
                return m;
            }
        },
        creditMemoRedemption: {
            findMany: async ({ where } = {}) => db.creditMemoRedemptions.filter(r => matchWhere(r, where)),
            count: async ({ where }) => db.creditMemoRedemptions.filter(r => matchWhere(r, where)).length,
            createMany: async ({ data }) => {
                for (const r of data) db.creditMemoRedemptions.push({ id: `red-${++db.seq.red}`, createdAt: new Date(), ...r });
                return { count: data.length };
            },
            update: async ({ where, data }) => {
                const r = db.creditMemoRedemptions.find(x => matchWhere(x, where));
                if (r) Object.assign(r, data);
                return r;
            }
        },
        inventoryBalance: {
            upsert: async ({ where, create, update }) => {
                const key = where.productId_storeId;
                let row = db.inventoryBalances.find(b => b.productId === key.productId && b.storeId === key.storeId);
                if (row) {
                    if (update.quantity?.increment) row.quantity += update.quantity.increment;
                } else {
                    row = { id: `ib-${db.inventoryBalances.length + 1}`, ...create };
                    db.inventoryBalances.push(row);
                }
                return row;
            },
            updateMany: async ({ where, data }) => {
                const rows = db.inventoryBalances.filter(b => matchWhere(b, where));
                rows.forEach(r => { if (data.quantity?.decrement) r.quantity -= data.quantity.decrement; });
                return { count: rows.length };
            }
        },
        repair: {
            findMany: async ({ where } = {}) => db.repairs.filter(r => matchWhere(r, where)),
            findFirst: async ({ where }) => db.repairs.find(r => matchWhere(r, where)) || null,
            create: async ({ data }) => {
                const row = { id: `rep-${++db.seq.rep}`, ...data };
                db.repairs.push(row);
                return row;
            }
        },
        audit: {
            create: async ({ data }) => {
                const row = { id: `aud-${++db.seq.audit}`, createdAt: new Date(), ...data };
                db.audits.push(row);
                return row;
            }
        },
        customerLedger: {
            create: async ({ data }) => {
                const row = { id: `cl-${++db.seq.ledger}`, createdAt: new Date(), ...data };
                db.customerLedgers.push(row);
                return row;
            }
        },
        goldBarSale: { findMany: async () => [], findFirst: async () => null },
        customOrder: { findMany: async () => [], findFirst: async () => null },
        scheme: {
            findMany: async ({ where } = {}) => (db.schemes || []).filter(s => matchWhere(s, where)),
            findUnique: async ({ where } = {}) => (db.schemes || []).find(s => matchWhere(s, where)) || null,
            update: async ({ where, data }) => {
                const s = (db.schemes || []).find(x => matchWhere(x, where));
                if (s) Object.assign(s, data);
                return s || {};
            }
        }
    };

    return { db, prismaMock };
}

// Intercept dependencies not present when node_modules is absent
const { db, prismaMock } = createMemoryDB();
const mockOtpStore = new Map();
const mockCacheStore = new Map();
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '@prisma/client') {
        return { Prisma: { Decimal: SimpleDecimal } };
    }
    if (request.endsWith('/config/prisma') || request === '../../config/prisma' || request === '../config/prisma') {
        return prismaMock;
    }
    if (request === '../../config' || request.endsWith('/config')) {
        return {
            cacheHelper: {
                get: async (k) => mockCacheStore.get(k) ?? null,
                set: async (k, v) => { mockCacheStore.set(k, v); },
                del: async (k) => { mockCacheStore.delete(k); }
            }
        };
    }
    if (request.includes('otpService')) {
        return {
            generateAndStoreOTP: async (key) => {
                const otp = '654321';
                mockOtpStore.set(key, otp);
                return otp;
            },
            verifyOTP: async (key, otp) => {
                if (mockOtpStore.get(key) === String(otp).trim()) return true;
                throw new Error('Invalid or expired OTP');
            }
        };
    }
    if (request.includes('auth.service')) {
        return {
            verifyPOSOverride: async (phoneOrEmail, password) => {
                if (phoneOrEmail === 'mgr@test.com' && password === 'MgrPass@123') {
                    return { success: true, manager: { id: 'mgr-1', name: 'Store Manager', role: 'store_manager' } };
                }
                const err = new Error('Invalid manager credentials');
                err.statusCode = 401;
                throw err;
            }
        };
    }
    if (request.includes('inventory.service')) {
        return {
            updateStock: async (productId, delta, opts) => {
                const p = db.products.find(x => x.id === productId);
                const before = p.stock;
                p.stock = Math.max(0, before + delta);
                return { beforeQuantity: before, afterQuantity: p.stock };
            }
        };
    }
    if (request.includes('customer-ledger.service')) {
        return {
            recordTransactionPrisma: async (entry) => {
                db.customerLedgers.push({ id: `cl-${++db.seq.ledger}`, ...entry });
            }
        };
    }
    if (request.includes('accounting/cashbook.service')) {
        return { updateCashbookOnEventPrisma: async () => {} };
    }
    if (request.includes('user/loyalty.service')) {
        return {
            awardPointsPrisma: async () => {},
            deductPoints: async (customerId, amount) => {
                const u = db.users.find(x => x.id === customerId);
                if (u) u.loyaltyPoints = Math.max(0, u.loyaltyPoints - Math.floor(amount / 1000));
            }
        };
    }
    if (request.includes('email.job')) {
        return { sendEmail: async () => {} };
    }
    if (request.includes('emailTemplates')) {
        return { generatePOSBillEmail: () => ({ subject: '', text: '', html: '' }) };
    }
    if (request.includes('utrValidator')) {
        return { validateAndCheckDuplicateUtr: async () => 'UTR123', findDuplicateUtr: async () => null };
    }
    if (request === 'csv-parser') {
        return () => ({});
    }
    if (request === 'json2csv') {
        return { Parser: class { parse() { return ''; } } };
    }
    if (request.includes('utils/logger')) {
        return { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    }
    if (request.includes('pricing.service')) {
        return {};
    }
    return origLoad.apply(this, arguments);
};

const salesReturnService = require('../modules/sales-return/salesReturn.service');
const posOrderService = require('../modules/pos-order/pos-order.service');
const reportsService = require('../modules/reports/reports.service');

const staffUser = { id: 'staff-1', name: 'Sales Staff', role: 'sales_staff' };

test('Scenario 1 & 2 & 9: 7-Day Eligible Return with Gold Rate Protection (Market Rate +17% Ignored) & Credit-Memo-Only', async () => {
    // Current 22K rate is ₹8,200/g, original invoice CS-INV-001 was billed 3 days ago at ₹7,000/g
    const lookup = await salesReturnService.lookupInvoiceForReturn({ invoiceNumber: 'CS-INV-001', currentStoreId: 'CS-PUNE' });
    assert.equal(lookup.invoices[0].eligible, true);
    assert.equal(lookup.invoices[0].daysSincePurchase, 3);

    // Reject cash refund attempt
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-cash-reject',
            channel: 'POS',
            orderId: 'pos-1',
            refundMethod: 'cash',
            items: [{ orderItemId: 'poi-1' }]
        }, staffUser, 'CS-PUNE'),
        /Credit-Memo-only/
    );

    // Valid credit-memo return
    const res = await salesReturnService.createReturn({
        idempotencyKey: 'idem-inv1-1',
        channel: 'POS',
        orderId: 'pos-1',
        customerId: 'cust-1',
        refundMethod: 'CREDIT_MEMO',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-1', condition: 'GOOD' }]
    }, staffUser, 'CS-PUNE');

    assert.equal(res.salesReturn.goldCreditAmount, 70000); // 10g * ₹7,000 (NOT ₹8,200!)
    assert.equal(res.salesReturn.makingCreditAmount, 5000); // 100% refundable making
    assert.equal(res.salesReturn.taxAdjustmentAmount, 2250);
    assert.equal(res.salesReturn.totalCreditAmount, 77250);
    assert.equal(res.creditMemo.isRateLocked, true);
    assert.equal(res.creditMemo.lockedGoldRate, 7000);
    assert.equal(res.creditMemo.lockedGrams, 10);
    assert.equal(res.creditMemo.balance, 77250);
    assert.equal(res.creditMemo.memoCategory, 'SALES_RETURN');
    // Stock restored once on approved QC
    assert.equal(db.products.find(p => p.id === 'prod-22k').stock, 1);

    // Scenario 15: Idempotent retry does not create duplicate memo
    const retry = await salesReturnService.createReturn({
        idempotencyKey: 'idem-inv1-1',
        channel: 'POS',
        orderId: 'pos-1',
        items: [{ orderItemId: 'poi-1' }]
    }, staffUser, 'CS-PUNE');
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.creditMemo.id, res.creditMemo.id);

    // Scenario 1 & 4: Attempting to return same item again with a new key is rejected
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-inv1-dup',
            channel: 'POS',
            orderId: 'pos-1',
            items: [{ orderItemId: 'poi-1' }]
        }, staffUser, 'CS-PUNE'),
        /already been fully returned/
    );
});

test('Scenario 1 & 14: Cancelled Invoice, Wrong Customer, Expired >7 Days & Audited Manager Override', async () => {
    // Cancelled invoice rejected
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-cancelled',
            channel: 'POS',
            orderId: 'pos-4',
            items: [{ orderItemId: 'poi-1' }]
        }, staffUser, 'CS-PUNE'),
        /cancelled invoice/
    );

    // Wrong customer rejected
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-wrong-cust',
            channel: 'POS',
            orderId: 'pos-2',
            customerId: 'cust-2',
            items: [{ orderItemId: 'poi-2a' }]
        }, staffUser, 'CS-PUNE'),
        /different customer/
    );

    // > 7 days rejected without Management OTP + reason
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-expired-no-mgr',
            channel: 'POS',
            orderId: 'pos-3',
            items: [{ orderItemId: 'poi-3' }]
        }, staffUser, 'CS-PUNE'),
        /Exception reason is required|Management OTP/
    );

    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-expired-no-otp',
            channel: 'POS',
            orderId: 'pos-3',
            overrideReason: 'VIP customer medical travel exception',
            items: [{ orderItemId: 'poi-3' }]
        }, staffUser, 'CS-PUNE'),
        /Management OTP Authorization Required/
    );

    // Send Management OTP (to management phone) & reject wrong OTP
    const otpReq = await salesReturnService.requestReturnManagementOtp({ orderId: 'pos-3', channel: 'POS' }, staffUser);
    assert.ok(otpReq.otp);
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-expired-bad-otp',
            channel: 'POS',
            orderId: 'pos-3',
            overrideReason: 'VIP customer medical travel exception',
            managementOtp: '000000',
            items: [{ orderItemId: 'poi-3' }]
        }, staffUser, 'CS-PUNE'),
        /Invalid or expired Management OTP/
    );

    // > 7 days succeeds with valid Management OTP + optional Manager Override & creates Audit log
    const mgrRes = await salesReturnService.createReturn({
        idempotencyKey: 'idem-expired-with-mgr',
        channel: 'POS',
        orderId: 'pos-3',
        overrideReason: 'VIP customer medical travel exception',
        managementOtp: otpReq.otp,
        managerOverride: { phoneOrEmail: 'mgr@test.com', password: 'MgrPass@123' },
        items: [{ orderItemId: 'poi-3', condition: 'GOOD' }]
    }, staffUser, 'CS-PUNE');

    assert.equal(mgrRes.salesReturn.isExceptionOverride, true);
    assert.equal(mgrRes.salesReturn.approvedById, 'mgr-1');
    assert.equal(mgrRes.salesReturn.goldCreditAmount, 68000); // Original Day-10 rate ₹6,800/g
});

test('Scenario 3 & 4: Day 7 Multi-Purity (14K + 18K + 22K), Partial Qty (1 of 3 then 2 of 3) WITH 22K Normalization & Gold Hold', async () => {
    // Return 14K + 18K + 1 of 3 qty of 22K on Day 7 boundary
    const part1 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-multi-1',
        channel: 'POS',
        orderId: 'pos-2',
        approveInspectionNow: true,
        items: [
            { orderItemId: 'poi-2a', returnMode: 'FULL', returnedQty: 1 },
            { orderItemId: 'poi-2b', returnMode: 'FULL', returnedQty: 1 },
            { orderItemId: 'poi-2c', returnMode: 'PARTIAL_QTY', returnedQty: 1, returnedNetWeight: 3 }
        ]
    }, staffUser, 'CS-PUNE');

    // 14K: 5*4500 = 22500 | 18K: 10*5800 = 58000 | 22K (1/3): 3*7100 = 21300 => total gold = 101800
    // Normalized 22K hold: (5*14 + 10*18 + 3*22) / 22 = 316 / 22 = 14.3636g (22K) | Pure 24K = 13.1667g
    assert.equal(part1.salesReturn.goldCreditAmount, 101800);
    assert.equal(part1.creditMemo.isRateLocked, true);
    assert.equal(part1.creditMemo.referencePurity, '22K');
    assert.equal(part1.creditMemo.lockedGrams, 14.3637);
    assert.equal(part1.creditMemo.lockedPureGrams, 13.1667);
    assert.equal(part1.creditMemo.lockedGoldRate, 7087.31); // 101800 / 14.3637
    const buckets = part1.creditMemo.returnMetadata.purityBuckets;
    assert.equal(buckets.length, 3);
    assert.deepEqual(buckets.map(b => ({ purity: b.purity, grams: b.grams, rate: b.rate })), [
        { purity: '14K', grams: 5, rate: 4500 },
        { purity: '18K', grams: 10, rate: 5800 },
        { purity: '22K', grams: 3, rate: 7100 }
    ]);

    // Return remaining 2 of 3 qty of 22K
    const part2 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-multi-2',
        channel: 'POS',
        orderId: 'pos-2',
        approveInspectionNow: true,
        items: [
            { orderItemId: 'poi-2c', returnMode: 'PARTIAL_QTY', returnedQty: 2, returnedNetWeight: 6 }
        ]
    }, staffUser, 'CS-PUNE');

    assert.equal(part2.salesReturn.goldCreditAmount, 42600); // 6g * 7100
    assert.equal(part2.creditMemo.referencePurity, '22K');
    assert.equal(part2.creditMemo.lockedGoldRate, 7100);
    assert.equal(db.posOrders.find(o => o.id === 'pos-2').status, 'returned');
});

test('Scenario 4: Sequential Partial Fractional Weight Returns (4.000g then 6.000g on qty=1) & Over-Weight Rejection', async () => {
    const r1 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-wt-1',
        channel: 'POS',
        orderId: 'pos-7',
        items: [{ orderItemId: 'poi-7', returnMode: 'PARTIAL_WEIGHT', returnedQty: 1, returnedNetWeight: 4.000 }]
    }, staffUser, 'CS-PUNE');
    assert.equal(r1.salesReturn.goldCreditAmount, 28000); // 4g * 7000

    // Attempt to return 6.500g (> remaining 6.000g) must fail
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-wt-over',
            channel: 'POS',
            orderId: 'pos-7',
            items: [{ orderItemId: 'poi-7', returnMode: 'PARTIAL_WEIGHT', returnedQty: 1, returnedNetWeight: 6.500 }]
        }, staffUser, 'CS-PUNE'),
        /exceeds remaining purchased weight/
    );

    // Return exact remaining 6.000g succeeds
    const r2 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-wt-2',
        channel: 'POS',
        orderId: 'pos-7',
        items: [{ orderItemId: 'poi-7', returnMode: 'PARTIAL_WEIGHT', returnedQty: 1, returnedNetWeight: 6.000 }]
    }, staffUser, 'CS-PUNE');
    assert.equal(r2.salesReturn.goldCreditAmount, 42000); // 6g * 7000
    assert.equal(db.posOrders.find(o => o.id === 'pos-7').status, 'returned');
});

test('Scenario 5 & 6 & 11: Online Diamond Return (Cross-Channel) + Mixed Gold/Diamond Component Returns & QC Inspection', async () => {
    // Online Diamond-Only Ring returned at Mumbai branch (cross-channel)
    const diaRet = await salesReturnService.createReturn({
        idempotencyKey: 'idem-online-dia',
        channel: 'ONLINE',
        orderId: 'ord-6',
        approveInspectionNow: false, // Holds in PENDING_INSPECTION!
        items: [{ orderItemId: 'oi-6', condition: 'MISSING_STONE', missingStoneCount: 1, deductionAmount: 5000 }]
    }, staffUser, 'CS-MUM');

    assert.equal(diaRet.salesReturn.goldCreditAmount, 0);
    assert.equal(diaRet.salesReturn.diamondCreditAmount, 75000);
    assert.equal(diaRet.salesReturn.makingCreditAmount, 8000);
    assert.equal(diaRet.salesReturn.deductionAmount, 5000);
    assert.equal(diaRet.salesReturn.status, 'PENDING_INSPECTION');
    assert.equal(diaRet.creditMemo.isRateLocked, false);
    // Stock NOT restored while PENDING_INSPECTION
    assert.equal(db.products.find(p => p.id === 'prod-dia').stock, 0);

    // QC routes damaged/missing-stone item to Repair (still no sellable stock)
    await salesReturnService.inspectReturn(diaRet.salesReturn.id, {
        items: [{ returnItemId: diaRet.salesReturn.items[0].id, inspectionStatus: 'SENT_FOR_REPAIR', inspectionNotes: 'Replace missing prong diamond' }]
    }, staffUser);
    assert.equal(db.products.find(p => p.id === 'prod-dia').internalState, 'IN_REPAIR');
    assert.equal(db.products.find(p => p.id === 'prod-dia').stock, 0);
    assert.equal(db.repairs.length, 1);

    // Mixed Gold + Diamond item split: GOLD_ONLY then DIAMOND_ONLY sums cleanly
    const mixGold = await salesReturnService.createReturn({
        idempotencyKey: 'idem-mix-gold',
        channel: 'POS',
        orderId: 'pos-5',
        items: [{ orderItemId: 'poi-5', returnMode: 'GOLD_ONLY', returnedQty: 1, returnedNetWeight: 10 }]
    }, staffUser, 'CS-PUNE');
    assert.equal(mixGold.salesReturn.goldCreditAmount, 59000);
    assert.equal(mixGold.salesReturn.diamondCreditAmount, 0);

    const mixDia = await salesReturnService.createReturn({
        idempotencyKey: 'idem-mix-dia',
        channel: 'POS',
        orderId: 'pos-5',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-5', returnMode: 'DIAMOND_ONLY', returnedQty: 1, returnedDiamondCarat: 2.0 }]
    }, staffUser, 'CS-PUNE');
    assert.equal(mixDia.salesReturn.goldCreditAmount, 0);
    assert.equal(mixDia.salesReturn.diamondCreditAmount, 74000); // 72000 diamond + 2000 precious stone = 100% stone component
    // Combined GOLD_ONLY + DIAMOND_ONLY equals 100% of original billed subtotal + GST!
    const combinedTotal = Number((mixGold.salesReturn.totalCreditAmount + mixDia.salesReturn.totalCreditAmount).toFixed(2));
    assert.ok(Math.abs(combinedTotal - 145436) <= 0.05, `Expected combined ${combinedTotal} ~ 145436`);
});

test('Scenario 10 & 16: Redeeming Rate-Locked + INR Return Credit Memo AND Preserving Existing Advance Rate-Lock Regression', async () => {
    // Retrieve the CS-INV-001 return memo (10g @ ₹7,000, balance ₹77,250)
    const retMemo = db.creditMemos.find(m => m.memoCategory === 'SALES_RETURN' && m.lockedGoldRate === 7000 && m.lockedGrams === 10);
    assert.ok(retMemo);

    // Buy New 12g 22K Necklace when current market rate is ₹8,200/g
    // Expected: 10g locked @ ₹7,000 = ₹70,000; remaining 2g @ ₹8,200 = ₹16,400; making 12*500=6,000; sub=92,400; GST 3%=2,772; Total=95,172
    // Return memo applies FULL ₹77,250 (₹70,000 gold + ₹7,250 saved making/tax INR!)
    const cart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-22K', quantity: 1 }],
        'CS-PUNE',
        null,
        [retMemo.memoId]
    );

    assert.equal(cart.summary.goldLock.memos[0].consumedRefGrams, 10);
    assert.equal(cart.summary.goldLock.memos[0].consumedValue, 77250);
    assert.equal(cart.summary.total, 95172); // 10*7000 + 2*8200 + 6000 + 2772 = 95,172 (saved ₹12,000 from rate lock!)

    // Regression: Existing 50% ADVANCE memo (CS-CM-001: 10g @ ₹7,000, ₹35,000 deposit) works identically!
    const advCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-22K', quantity: 1 }],
        'CS-PUNE',
        null,
        ['CS-CM-001']
    );
    assert.equal(advCart.summary.goldLock.memos[0].consumedRefGrams, 10);
    assert.equal(advCart.summary.goldLock.memos[0].consumedValue, 35000);

    // Redeeming Return Credit Memo against Diamond-only product (₹80,000 total) works with INR balance!
    const diaCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-DIA', quantity: 1 }],
        'CS-PUNE',
        null,
        [retMemo.memoId]
    );
    assert.equal(diaCart.summary.total, 72100); // 65000 + 5000 + 3% GST = 72100
    assert.equal(diaCart.summary.goldLock.memos[0].consumedValue, 72100);
    assert.equal(diaCart.summary.goldLock.memos[0].remainingBalance, 5150);
});

test('Scenario 9 & 13: Authorized Return Cancellation & GST Credit Note Summary', async () => {
    const gstBefore = await reportsService.getGSTSummary('CS-PUNE');
    assert.ok(gstBefore.returnCount >= 4);
    assert.ok(gstBefore.returnTaxAdjustment > 0);
    assert.equal(gstBefore.cgst + gstBefore.sgst, gstBefore.totalGST);

    // Cancel the Day-10 override return (unused memo) -> restores order & reverses credit memo & ledger
    const overrideRet = db.salesReturns.find(r => r.isExceptionOverride === true);
    const cancelled = await salesReturnService.cancelReturn(overrideRet.id, 'Customer decided to keep jewellery', staffUser);
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal(db.creditMemos.find(m => m.id === overrideRet.creditMemoId).status, 'cancelled');
    assert.equal(db.posOrders.find(o => o.id === 'pos-3').status, 'completed');
});

test('Scenario 10 & 12: End-to-End POS Checkout with Return Credit Memo, Exchange Chain & Policy Check', async () => {
    const retMemo = db.creditMemos.find(m => m.memoCategory === 'SALES_RETURN' && m.lockedGoldRate === 7000 && m.lockedGrams === 10);

    // Redeem ₹77,250 Return Credit Memo + ₹17,922 Cash on a new 12g 22K necklace (₹95,172 total)
    const newOrder = await posOrderService.createOrder({
        shop_id: 'CS-PUNE',
        customerId: 'cust-1',
        billedBy: 'staff-1',
        subTotal: 92400,
        taxTotal: 2772,
        discountTotal: 0,
        grandTotal: 95172,
        skipCreditMemoOtp: true,
        items: [{
            product: 'prod-new-22k',
            sku: 'SKU-NEW-22K',
            quantity: 1,
            price: 95172,
            goldRateAtTime: 7200,
            calculatedPrice: {
                metalValue: 86400,
                originalMakingCharge: 6000,
                makingCharge: 6000,
                stoneValue: 0,
                discountAmount: 0,
                subtotal: 92400,
                gst: 2772,
                finalTotal: 95172,
                rateUsed: 7200,
                currentPurityRate: 8200
            },
            totalAmount: 95172
        }],
        payments: [
            { method: 'credit_memo', referenceId: retMemo.memoId, amount: 77250, consumedRefGrams: 10, goldCreditUsed: 70000, nonGoldCreditUsed: 7250 },
            { method: 'cash', amount: 17922 }
        ]
    });

    assert.equal(newOrder.orderNumber.startsWith('CS-INV-'), true);
    assert.equal(db.creditMemos.find(m => m.id === retMemo.id).status, 'applied');
    assert.equal(db.creditMemos.find(m => m.id === retMemo.id).balance, 0);
    assert.equal(db.creditMemoRedemptions.length, 1);

    // Cancel check: trying to cancel the original return AFTER its credit memo was redeemed must fail!
    const origRet = db.salesReturns.find(r => r.creditMemoId === retMemo.id);
    await assert.rejects(
        () => salesReturnService.cancelReturn(origRet.id, 'Late cancel attempt', staffUser),
        /already been partially or fully redeemed/
    );

    // Exchange Chain (Scenario 12): Returning the newly exchanged necklace within 7 days uses its snapshotted ₹86,400 gold value!
    const exchangeReturn = await salesReturnService.createReturn({
        idempotencyKey: 'idem-exchange-chain',
        channel: 'POS',
        orderId: newOrder.id,
        items: [{ orderItemId: newOrder.items[0].id }]
    }, staffUser, 'CS-PUNE');
    assert.equal(exchangeReturn.salesReturn.goldCreditAmount, 86400);
    assert.equal(exchangeReturn.salesReturn.totalCreditAmount, 95172);
});

test('Scenario 6 & 10: Gold + Diamond Ring (18K Gold + Diamond) Return & Redemption WITH 22K Normalization (Same as Credit Memo)', async () => {
    // Return 18K Gold (4.850g @ ₹5,800/g = ₹28,130) + Diamond (0.750ct = ₹45,000) + Making (₹6,000) + GST (₹2,373.90) = ₹81,503.90
    const ringRet = await salesReturnService.createReturn({
        idempotencyKey: 'idem-18k-ring-return',
        channel: 'POS',
        orderId: 'pos-8',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-8', condition: 'GOOD' }]
    }, staffUser, 'CS-PUNE');

    assert.equal(ringRet.salesReturn.goldCreditAmount, 28130);
    assert.equal(ringRet.salesReturn.diamondCreditAmount, 45000);
    assert.equal(ringRet.salesReturn.makingCreditAmount, 6000);
    assert.equal(ringRet.salesReturn.taxAdjustmentAmount, 2373.90);
    assert.equal(ringRet.salesReturn.totalCreditAmount, 81503.90);

    // Normalized to 22K benchmark hold (same as ADVANCE Credit Memo):
    // 4.850g of 18K -> 3.6375g pure 24K -> 3.9682g 22K @ ₹7,088.86/g (= ₹28,130.01)
    const ringMemo = ringRet.creditMemo;
    assert.equal(ringMemo.referencePurity, '22K');
    assert.equal(ringMemo.lockedPureGrams, 3.6375);
    assert.equal(ringMemo.lockedGrams, 3.9682);
    assert.equal(ringMemo.lockedGoldRate, 7088.86);
    assert.equal(ringMemo.goldCreditBalance, 28130);
    assert.equal(ringMemo.diamondCreditBalance, 45000);
    assert.equal(ringMemo.makingCreditBalance, 6000);
    assert.equal(ringMemo.taxCreditBalance, 2373.90);

    // Redeem against New 18K Gold (6.000g @ current ₹6,709/g) + Diamond (1.000ct @ ₹65,000) + Making (₹8,000) Ring:
    // Pure gold conversion deducts full 3.9682g 22K hold -> covers 4.850g 18K gold at ₹28,130 locked value!
    const newRingCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-18K-GD-RING', quantity: 1 }],
        'CS-PUNE',
        null,
        [ringMemo.memoId]
    );

    assert.equal(newRingCart.items[0].calculatedPrice.rateLock.referencePurity, '22K');
    assert.equal(newRingCart.items[0].calculatedPrice.rateLock.lockedRate, 7088.86);
    assert.ok(Math.abs(newRingCart.items[0].calculatedPrice.rateLock.appliedProductGrams - 4.85) < 0.0001);
    assert.equal(newRingCart.items[0].calculatedPrice.diamondValue, 65000);
    assert.equal(newRingCart.summary.goldLock.memos[0].consumedRefGrams, 3.9682);
    assert.equal(newRingCart.summary.goldLock.memos[0].consumedValue, 81503.90);
    assert.equal(newRingCart.summary.goldLock.memos[0].goldCreditUsed, 28130);
    assert.equal(newRingCart.summary.goldLock.memos[0].nonGoldCreditUsed, 53373.90);

    // Also verify multi-purity memo (14K+18K+22K normalized into 14.3637g 22K @ ₹7,087.31/g)
    // covers full 6.000g of new 18K ring via 24K pure-gold cross-purity deduction (6*18/22 = 4.9091g 22K deducted)!
    const multiMemo = db.creditMemos.find(m => m.lockedGrams === 14.3637);
    const multiCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-18K-GD-RING', quantity: 1 }],
        'CS-PUNE',
        null,
        [multiMemo.memoId]
    );
    assert.equal(multiCart.items[0].calculatedPrice.rateLock.referencePurity, '22K');
    assert.equal(multiCart.items[0].calculatedPrice.rateLock.lockedRate, 7087.31);
    assert.equal(multiCart.items[0].calculatedPrice.rateLock.appliedProductGrams, 6);
    assert.equal(multiCart.summary.goldLock.memos[0].consumedRefGrams, 4.9091);
});

test('Scenario 2 & 1: Market Gold Rate Drops Below Billing Rate + Cross-Branch Policy Blocking', async () => {
    // Drop market 22K rate from ₹8,200 down to ₹5,800 (LOWER than original ₹7,000/g!)
    db.goldRates.find(g => g.purity === '22K').ratePerGram = 5800;

    // Seed Invoice 9 purchased at Pune (Day 5, 22K 5g @ ₹7,000/g)
    db.posOrders.push({
        id: 'pos-9', orderNumber: 'CS-INV-009', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 37500, taxTotal: 1125, discountTotal: 0, grandTotal: 38625,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 5 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push({
        id: 'poi-9', posOrderId: 'pos-9', productId: 'prod-22k', quantity: 1,
        unitPrice: 38625, metalRate: 7000, discount: 0, taxAmount: 1125, totalPrice: 38625,
        metalType: 'Gold', purity: '22K', grossWeight: 5, netWeight: 5, stoneWeight: 0,
        billingMetalRate: 7000, metalValue: 35000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 2500, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // If Mumbai branch policy disables cross-branch returns, return at Mumbai is blocked (403)
    await salesReturnService.updatePolicy('CS-MUM', { allowCrossBranchReturn: false }, 'mgr-1');
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-cross-blocked',
            channel: 'POS',
            orderId: 'pos-9',
            items: [{ orderItemId: 'poi-9' }]
        }, staffUser, 'CS-MUM'),
        /Cross-branch returns are disabled/
    );

    // Re-enable cross-branch & verify lower market rate (₹5,800) still yields original ₹7,000/g!
    await salesReturnService.updatePolicy('CS-MUM', { allowCrossBranchReturn: true }, 'mgr-1');
    const dropRet = await salesReturnService.createReturn({
        idempotencyKey: 'idem-rate-drop',
        channel: 'POS',
        orderId: 'pos-9',
        items: [{ orderItemId: 'poi-9' }]
    }, staffUser, 'CS-MUM');

    assert.equal(dropRet.salesReturn.goldCreditAmount, 35000); // 5g * ₹7,000 (NOT ₹5,800!)
    assert.equal(dropRet.creditMemo.lockedGoldRate, 7000);
    assert.equal(dropRet.salesReturn.originalStoreId, 'store-pune');
    assert.equal(dropRet.salesReturn.processedStoreId, 'store-mum');
});

test('Scenario 7 & 8: Making Charge Policies (FULL / PARTIAL / NON_REFUNDABLE), Fully Discounted Making & Scheme Purchases', async () => {
    // Seed Invoice 10: Gold Scheme (100% making discount) + Diamond Scheme (40% diamond & making discount)
    db.posOrders.push({
        id: 'pos-10', orderNumber: 'CS-INV-010', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 80000, taxTotal: 2400, discountTotal: 0, grandTotal: 82400,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 2 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push(
        {
            id: 'poi-10a', posOrderId: 'pos-10', productId: 'prod-22k', quantity: 1,
            unitPrice: 36050, metalRate: 7000, discount: 5000, taxAmount: 1050, totalPrice: 36050,
            metalType: 'Gold', purity: '22K', grossWeight: 5, netWeight: 5, stoneWeight: 0,
            billingMetalRate: 7000, metalValue: 35000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
            makingCharges: 5000, makingDiscount: 5000, // 100% discounted making via Gold Scheme!
            additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0,
            pricingSnapshot: { schemeLock: { schemeType: 'GOLD', makingDiscountPercent: 100 } }
        },
        {
            id: 'poi-10b', posOrderId: 'pos-10', productId: 'prod-dia', quantity: 1,
            unitPrice: 46350, metalRate: 0, discount: 3200, taxAmount: 1350, totalPrice: 46350,
            metalType: null, purity: null, grossWeight: 0, netWeight: 0, stoneWeight: 0.3,
            billingMetalRate: 0, metalValue: 0, diamondCarat: 1.5, diamondValue: 40200, otherStoneValue: 0,
            makingCharges: 8000, makingDiscount: 3200, // 40% discounted making via Diamond Scheme -> net making = 4800
            additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0,
            pricingSnapshot: { schemeLock: { schemeType: 'DIAMOND', diamondDiscountPercent: 40 } }
        }
    );

    // 1. Test PARTIAL_PERCENT (50%) making policy via preview
    await salesReturnService.updatePolicy('CS-PUNE', { makingChargeRefundPolicy: 'PARTIAL_PERCENT', makingRefundPercent: 50 }, 'mgr-1');
    const halfPreview = await salesReturnService.previewReturn({
        channel: 'POS', orderId: 'pos-10', items: [{ orderItemId: 'poi-10a' }, { orderItemId: 'poi-10b' }]
    }, 'CS-PUNE');
    assert.equal(halfPreview.items[0].makingCredit, 0); // 100% scheme-discounted making -> 0 refund
    assert.equal(halfPreview.items[1].makingCredit, 2400); // 50% of net ₹4,800 making

    // 2. Test NON_REFUNDABLE (0%) making policy
    await salesReturnService.updatePolicy('CS-PUNE', { makingChargeRefundPolicy: 'NON_REFUNDABLE', makingRefundPercent: 0 }, 'mgr-1');
    const nonRefPreview = await salesReturnService.previewReturn({
        channel: 'POS', orderId: 'pos-10', items: [{ orderItemId: 'poi-10b' }]
    }, 'CS-PUNE');
    assert.equal(nonRefPreview.items[0].makingCredit, 0);

    // 3. Restore FULL (100%) policy for undamaged returns & verify exact scheme return
    await salesReturnService.updatePolicy('CS-PUNE', { makingChargeRefundPolicy: 'FULL', makingRefundPercent: 100 }, 'mgr-1');
    const fullSchemeRet = await salesReturnService.createReturn({
        idempotencyKey: 'idem-scheme-full',
        channel: 'POS',
        orderId: 'pos-10',
        items: [{ orderItemId: 'poi-10a' }, { orderItemId: 'poi-10b' }]
    }, staffUser, 'CS-PUNE');
    assert.equal(fullSchemeRet.salesReturn.goldCreditAmount, 35000);
    assert.equal(fullSchemeRet.salesReturn.diamondCreditAmount, 40200);
    assert.equal(fullSchemeRet.salesReturn.makingCreditAmount, 4800);
    assert.equal(fullSchemeRet.salesReturn.totalCreditAmount, 82400);
});

test('Scenario 10 & 11 & 14: Subsequent Order Cancellation Restores Credit Memo + Double-Restock Guard + Melting Routing', async () => {
    const prod22k = db.products.find(p => p.id === 'prod-22k');
    const stockBeforeInspect = prod22k.stock;

    // Take the Mumbai dropRet (which started as PENDING_INSPECTION) and approve restock TWICE -> stock must increment ONLY ONCE!
    const rawPendingRet = db.salesReturns.find(r => r.posOrderId === 'pos-9');
    const pendingRet = await salesReturnService.getReturnById(rawPendingRet.id);
    await salesReturnService.inspectReturn(pendingRet.id, {
        items: [{ returnItemId: pendingRet.items[0].id, inspectionStatus: 'APPROVED_RESTOCK', inspectedWeight: 5 }]
    }, staffUser);
    await salesReturnService.inspectReturn(pendingRet.id, {
        items: [{ returnItemId: pendingRet.items[0].id, inspectionStatus: 'APPROVED_RESTOCK', inspectedWeight: 5 }]
    }, staffUser);
    assert.equal(prod22k.stock, stockBeforeInspect + 1); // Atomic inventoryRestored guard prevented double restock!

    // Test SENT_FOR_MELTING on a new return (archives product, zero sellable stock added)
    const rawSchemeRet = db.salesReturns.find(r => r.posOrderId === 'pos-10');
    const schemeRet = await salesReturnService.getReturnById(rawSchemeRet.id);
    const meltTargetItem = schemeRet.items[0];
    const stockBeforeMelt = prod22k.stock;
    await salesReturnService.inspectReturn(schemeRet.id, {
        items: [{ returnItemId: meltTargetItem.id, inspectionStatus: 'SENT_FOR_MELTING', inspectionNotes: 'Refinery batch #M-09' }]
    }, staffUser);
    assert.equal(prod22k.stock, stockBeforeMelt);
    assert.equal(prod22k.internalState, 'MELTING');

    // Test Expired / Wrong-Customer Credit Memo Rejection in createOrder
    db.creditMemos.push({
        id: 'cm-exp', memoId: 'CS-CM-EXP', customerId: 'cust-1', status: 'active',
        originalAmount: 5000, balance: 5000, memoCategory: 'SALES_RETURN',
        expiresAt: new Date(Date.now() - 86400000)
    });
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
            subTotal: 5000, taxTotal: 150, grandTotal: 5150, skipCreditMemoOtp: true,
            items: [{ product: 'prod-new-22k', quantity: 1, price: 5150, totalAmount: 5150 }],
            payments: [{ method: 'credit_memo', referenceId: 'CS-CM-EXP', amount: 5000 }, { method: 'cash', amount: 150 }]
        }),
        /expired/
    );

    // Wrong customer attempting to redeem cust-1's memo must fail (403)
    const validMemo = schemeRet.creditMemo;
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-2', billedBy: 'staff-1',
            subTotal: 5000, taxTotal: 150, grandTotal: 5150, skipCreditMemoOtp: true,
            items: [{ product: 'prod-new-22k', quantity: 1, price: 5150, totalAmount: 5150 }],
            payments: [{ method: 'credit_memo', referenceId: validMemo.memoId, amount: 5000 }, { method: 'cash', amount: 150 }]
        }),
        /belongs to a different customer/
    );

    // Redeem validMemo on a new purchase, then PARTIALLY cancel (50%), then FULL cancel -> restores exact balance & grams!
    const redeemOrder = await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 80000, taxTotal: 2400, grandTotal: 82400, skipCreditMemoOtp: true,
        items: [{ product: 'prod-new-22k', quantity: 1, price: 82400, totalAmount: 82400 }],
        payments: [{ method: 'credit_memo', referenceId: validMemo.memoId, amount: 82400, consumedRefGrams: 5, goldCreditUsed: 35000, nonGoldCreditUsed: 47400 }]
    });
    assert.equal(db.creditMemos.find(m => m.id === validMemo.id).balance, 0);

    // Partial 50% cancellation restores ₹41,200 & 2.5g
    await posOrderService.reverseCreditMemoRedemptionsForOrder(redeemOrder.id, 0.5);
    assert.equal(db.creditMemos.find(m => m.id === validMemo.id).balance, 41200);
    assert.equal(db.creditMemos.find(m => m.id === validMemo.id).remainingGrams, 2.5);
    assert.equal(db.creditMemos.find(m => m.id === validMemo.id).status, 'active');
});

test('Multi-Item Basket Selection: Buy 5 Products & Return 2; Buy 3 Products & Return 1', async () => {
    // Seed Invoice 911 with 5 distinct jewellery products
    db.posOrders.push({
        id: 'pos-test-11', orderNumber: 'CS-INV-911', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 150000, taxTotal: 4500, discountTotal: 0, grandTotal: 154500,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 1 * 86400000), updatedAt: new Date()
    });
    const fiveItems = [
        { id: 'poi-11-1', productId: 'prod-22k', purity: '22K', netWeight: 5, billingMetalRate: 7000, metalValue: 35000, makingCharges: 2500, totalPrice: 38625 },
        { id: 'poi-11-2', productId: 'prod-18k', purity: '18K', netWeight: 4, billingMetalRate: 5800, metalValue: 23200, makingCharges: 2000, totalPrice: 25956 },
        { id: 'poi-11-3', productId: 'prod-14k', purity: '14K', netWeight: 3, billingMetalRate: 4500, metalValue: 13500, makingCharges: 1500, totalPrice: 15450 },
        { id: 'poi-11-4', productId: 'prod-dia', purity: null, netWeight: 0, billingMetalRate: 0, metalValue: 0, diamondCarat: 1.0, diamondValue: 40000, makingCharges: 5000, totalPrice: 46350 },
        { id: 'poi-11-5', productId: 'prod-18k-ring', purity: '18K', netWeight: 4.85, billingMetalRate: 5800, metalValue: 28130, diamondCarat: 0.5, diamondValue: 25000, makingCharges: 3000, totalPrice: 57813.90 }
    ];
    for (const it of fiveItems) {
        db.posOrderItems.push({
            id: it.id, posOrderId: 'pos-test-11', productId: it.productId, quantity: 1,
            unitPrice: it.totalPrice, metalRate: it.billingMetalRate, discount: 0,
            taxAmount: Number((it.totalPrice - it.totalPrice / 1.03).toFixed(2)), totalPrice: it.totalPrice,
            metalType: it.purity ? 'Gold' : null, purity: it.purity, grossWeight: it.netWeight, netWeight: it.netWeight,
            stoneWeight: 0, billingMetalRate: it.billingMetalRate, metalValue: it.metalValue,
            diamondCarat: it.diamondCarat || 0, diamondValue: it.diamondValue || 0, otherStoneValue: 0,
            makingCharges: it.makingCharges, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
            returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
        });
    }

    // Customer selects ONLY Product #2 (18K Chain) and Product #4 (Diamond Ring) out of the 5 products
    const ret2of5 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-5-ret-2',
        channel: 'POS',
        orderId: 'pos-test-11',
        approveInspectionNow: true,
        items: [
            { orderItemId: 'poi-11-2', returnMode: 'FULL' },
            { orderItemId: 'poi-11-4', returnMode: 'FULL' }
        ]
    }, staffUser, 'CS-PUNE');

    assert.equal(ret2of5.salesReturn.items.length, 2);
    assert.equal(ret2of5.salesReturn.goldCreditAmount, 23200);
    assert.equal(ret2of5.salesReturn.diamondCreditAmount, 40000);
    assert.equal(ret2of5.salesReturn.makingCreditAmount, 7000);
    assert.equal(ret2of5.salesReturn.totalCreditAmount, 72306); // 25956 + 46350
    assert.equal(db.posOrders.find(o => o.id === 'pos-test-11').status, 'partially_returned');

    // Lookup invoice again -> Products #1, #3, #5 are still returnable (remainingQty = 1), while #2 and #4 show remainingQty = 0
    const lookupAfter2 = await salesReturnService.lookupInvoiceForReturn({ invoiceNumber: 'CS-INV-911', currentStoreId: 'CS-PUNE' });
    const invItems = lookupAfter2.invoices[0].items;
    assert.equal(invItems.find(i => i.id === 'poi-11-1').remainingQty, 1);
    assert.equal(invItems.find(i => i.id === 'poi-11-2').remainingQty, 0);
    assert.equal(invItems.find(i => i.id === 'poi-11-3').remainingQty, 1);
    assert.equal(invItems.find(i => i.id === 'poi-11-4').remainingQty, 0);
    assert.equal(invItems.find(i => i.id === 'poi-11-5').remainingQty, 1);

    // Seed Invoice 912: Buy 3 products (1 line with quantity = 3, 5g each = 15g total) and return ONLY 1 product
    db.posOrders.push({
        id: 'pos-test-12', orderNumber: 'CS-INV-912', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 112500, taxTotal: 3375, discountTotal: 0, grandTotal: 115875,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 1 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push({
        id: 'poi-12', posOrderId: 'pos-test-12', productId: 'prod-22k', quantity: 3,
        unitPrice: 38625, metalRate: 7000, discount: 0, taxAmount: 3375, totalPrice: 115875,
        metalType: 'Gold', purity: '22K', grossWeight: 15, netWeight: 15, stoneWeight: 0,
        billingMetalRate: 7000, metalValue: 105000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 7500, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Return 1 out of 3 (5.000g out of 15.000g)
    const ret1of3 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-3-ret-1',
        channel: 'POS',
        orderId: 'pos-test-12',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-12', returnMode: 'PARTIAL_QTY', returnedQty: 1, returnedNetWeight: 5 }]
    }, staffUser, 'CS-PUNE');

    assert.equal(ret1of3.salesReturn.goldCreditAmount, 35000);
    assert.equal(ret1of3.salesReturn.makingCreditAmount, 2500);
    assert.equal(ret1of3.salesReturn.totalCreditAmount, 38625); // Exact 1/3 of ₹1,15,875!
    const lookup12 = await salesReturnService.lookupInvoiceForReturn({ invoiceNumber: 'CS-INV-912', currentStoreId: 'CS-PUNE' });
    assert.equal(lookup12.invoices[0].items[0].remainingQty, 2);
    assert.equal(lookup12.invoices[0].items[0].remainingWeight, 10);
});

test('Scenario 1, 9, 11 & 15: Cash Refund Block, Idempotency Recovery, Partial-Weight Cancel & Online Order Status Reset', async () => {
    // 1. Non-CREDIT_MEMO refund method strictly rejected (Credit-Memo-Only policy)
    await assert.rejects(
        () => salesReturnService.createReturn({
            idempotencyKey: 'idem-cash-block',
            channel: 'POS',
            orderId: 'pos-test-12',
            refundMethod: 'CASH',
            items: [{ orderItemId: 'poi-12', returnMode: 'PARTIAL_QTY', returnedQty: 1, returnedNetWeight: 5 }]
        }, staffUser, 'CS-PUNE'),
        /Credit-Memo-only/
    );

    // 2. Duplicate idempotencyKey recovers cleanly without creating duplicate Credit Memo or double inventory
    const first = await salesReturnService.createReturn({
        idempotencyKey: 'idem-dup-recovery',
        channel: 'POS',
        orderId: 'pos-test-12',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-12', returnMode: 'PARTIAL_QTY', returnedQty: 1, returnedNetWeight: 5 }]
    }, staffUser, 'CS-PUNE');
    const stockAfterFirst = db.products.find(p => p.id === 'prod-22k').stockQuantity;
    const retCountBeforeDup = db.salesReturns.length;

    const second = await salesReturnService.createReturn({
        idempotencyKey: 'idem-dup-recovery',
        channel: 'POS',
        orderId: 'pos-test-12',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-12', returnMode: 'PARTIAL_QTY', returnedQty: 1, returnedNetWeight: 5 }]
    }, staffUser, 'CS-PUNE');
    assert.equal(second.deduplicated, true);
    assert.equal(second.salesReturn.id, first.salesReturn.id);
    assert.equal(db.salesReturns.length, retCountBeforeDup);
    assert.equal(db.products.find(p => p.id === 'prod-22k').stockQuantity, stockAfterFirst);

    // 3. Partial-weight return on qty=1 item, then cancelReturn -> returnedQty stays >= 0 and weight restores
    db.posOrders.push({
        id: 'pos-test-14', orderNumber: 'CS-INV-914', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 75000, taxTotal: 2250, discountTotal: 0, grandTotal: 77250,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 1 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push({
        id: 'poi-14', posOrderId: 'pos-test-14', productId: 'prod-22k', quantity: 1,
        unitPrice: 77250, metalRate: 7000, discount: 0, taxAmount: 2250, totalPrice: 77250,
        metalType: 'Gold', purity: '22K', grossWeight: 10, netWeight: 10, stoneWeight: 0,
        billingMetalRate: 7000, metalValue: 70000, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 5000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    const partialWt = await salesReturnService.createReturn({
        idempotencyKey: 'idem-pw-cancel',
        channel: 'POS',
        orderId: 'pos-test-14',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-14', returnMode: 'PARTIAL_WEIGHT', returnedQty: 1, returnedNetWeight: 4 }]
    }, staffUser, 'CS-PUNE');
    const itemMid = db.posOrderItems.find(i => i.id === 'poi-14');
    assert.equal(itemMid.returnedQty, 0);
    assert.equal(itemMid.returnedWeight, 4);

    await salesReturnService.cancelReturn(partialWt.salesReturn.id, 'Customer changed mind before leaving', staffUser);
    const itemAfterCancel = db.posOrderItems.find(i => i.id === 'poi-14');
    assert.equal(itemAfterCancel.returnedQty, 0);
    assert.equal(itemAfterCancel.returnedWeight, 0);
    assert.equal(db.posOrders.find(o => o.id === 'pos-test-14').status, 'completed');

    // 4. Online order full return cancelled -> Order.orderStatus resets from 'returned' back to 'delivered'
    db.orders.push({
        id: 'ord-14', orderNumber: 'ORD-ONLINE-914', userId: 'cust-1',
        subTotal: 50000, taxTotal: 1500, discountTotal: 0, grandTotal: 51500,
        orderStatus: 'delivered', paymentStatus: 'completed', createdAt: new Date(Date.now() - 2 * 86400000)
    });
    db.orderItems.push({
        id: 'oi-14', orderId: 'ord-14', productId: 'prod-dia', quantity: 1,
        unitPrice: 51500, totalPrice: 51500, discount: 0, taxAmount: 1500,
        metalType: null, purity: null, netWeight: 0, grossWeight: 0, stoneWeight: 0.2,
        billingMetalRate: 0, metalValue: 0, diamondCarat: 1.0, diamondValue: 45000, otherStoneValue: 0,
        makingCharges: 5000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });
    const onlineFullRet = await salesReturnService.createReturn({
        idempotencyKey: 'idem-online-reset',
        channel: 'ONLINE',
        orderId: 'ord-14',
        approveInspectionNow: true,
        items: [{ orderItemId: 'oi-14', returnMode: 'FULL' }]
    }, staffUser, 'CS-PUNE');
    assert.equal(db.orders.find(o => o.id === 'ord-14').orderStatus, 'returned');

    await salesReturnService.cancelReturn(onlineFullRet.salesReturn.id, 'Online return cancelled by admin', staffUser);
    assert.equal(db.orders.find(o => o.id === 'ord-14').orderStatus, 'delivered');
});

test('Scenario 10, 14 & 16: Credit Memo Redemption Guards (Over-Balance, Expired, Cancelled, Wrong Customer, Multi-Purchase + Co-Pay)', async () => {
    const expiredMemo = {
        id: 'cm-exp', memoId: 'CS-CM-EXP-1', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'SALES_RETURN', status: 'active', balance: 20000, originalAmount: 20000,
        expiresAt: new Date(Date.now() - 86400000), isRateLocked: false
    };
    const cancelledMemo = {
        id: 'cm-canc', memoId: 'CS-CM-CANC-1', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'SALES_RETURN', status: 'cancelled', balance: 20000, originalAmount: 20000,
        expiresAt: new Date(Date.now() + 86400000), isRateLocked: false
    };
    const otherCustMemo = {
        id: 'cm-other', memoId: 'CS-CM-OTHER-1', customerId: 'cust-other', storeId: 'store-pune',
        memoCategory: 'SALES_RETURN', status: 'active', balance: 20000, originalAmount: 20000,
        expiresAt: new Date(Date.now() + 86400000), isRateLocked: false
    };
    const splitMemo = {
        id: 'cm-split', memoId: 'CS-CM-SPLIT-1', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'SALES_RETURN', status: 'active', balance: 50000, originalAmount: 50000,
        goldCreditBalance: 35000, diamondCreditBalance: 10000, makingCreditBalance: 3500, taxCreditBalance: 1500,
        redeemableOnGold: true, redeemableOnDiamond: true,
        isRateLocked: true, lockedGoldRate: 7000, remainingGrams: 5, remainingPureGrams: 5, referencePurity: '22K',
        returnMetadata: { purityBuckets: [{ purity: '22K', grams: 5, remainingGrams: 5, rate: 7000 }] },
        expiresAt: new Date(Date.now() + 365 * 86400000), version: 1
    };
    db.creditMemos.push(expiredMemo, cancelledMemo, otherCustMemo, splitMemo);

    // 1. Expired memo rejected
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
            subTotal: 20000, taxTotal: 600, grandTotal: 20600, skipCreditMemoOtp: true,
            items: [{ product: 'prod-22k', quantity: 1, price: 20600, totalAmount: 20600 }],
            payments: [{ method: 'credit_memo', referenceId: 'CS-CM-EXP-1', amount: 20000 }]
        }),
        /expired/i
    );

    // 2. Cancelled / inactive memo rejected
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
            subTotal: 20000, taxTotal: 600, grandTotal: 20600, skipCreditMemoOtp: true,
            items: [{ product: 'prod-22k', quantity: 1, price: 20600, totalAmount: 20600 }],
            payments: [{ method: 'credit_memo', referenceId: 'CS-CM-CANC-1', amount: 20000 }]
        }),
        /not active|cancelled/i
    );

    // 3. Another customer's memo rejected
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
            subTotal: 20000, taxTotal: 600, grandTotal: 20600, skipCreditMemoOtp: true,
            items: [{ product: 'prod-22k', quantity: 1, price: 20600, totalAmount: 20600 }],
            payments: [{ method: 'credit_memo', referenceId: 'CS-CM-OTHER-1', amount: 20000 }]
        }),
        /belongs to a different customer/i
    );

    // 4. Attempting to redeem beyond available credit balance rejected
    await assert.rejects(
        () => posOrderService.createOrder({
            shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
            subTotal: 60000, taxTotal: 1800, grandTotal: 61800, skipCreditMemoOtp: true,
            items: [{ product: 'prod-22k', quantity: 1, price: 61800, totalAmount: 61800 }],
            payments: [{ method: 'credit_memo', referenceId: 'CS-CM-SPLIT-1', amount: 55000 }]
        }),
        /insufficient balance/i
    );

    // 5. Purchase 1 < available credit (₹20,000 used of ₹50,000) -> ₹30,000 remains active
    await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 19417.48, taxTotal: 582.52, grandTotal: 20000, skipCreditMemoOtp: true,
        items: [{ product: 'prod-22k', quantity: 1, price: 20000, totalAmount: 20000 }],
        payments: [{ method: 'credit_memo', referenceId: 'CS-CM-SPLIT-1', amount: 20000, consumedRefGrams: 2, goldCreditUsed: 14000, nonGoldCreditUsed: 6000 }]
    });
    assert.equal(db.creditMemos.find(m => m.id === 'cm-split').balance, 30000);
    assert.equal(db.creditMemos.find(m => m.id === 'cm-split').status, 'active');

    // 6. Purchase 2 > remaining credit (₹30,000 credit + ₹10,000 UPI + ₹5,000 Card) -> memo exhausted & marked redeemed
    await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 43689.32, taxTotal: 1310.68, grandTotal: 45000, skipCreditMemoOtp: true,
        items: [{ product: 'prod-18k-ring', quantity: 1, price: 45000, totalAmount: 45000 }],
        payments: [
            { method: 'credit_memo', referenceId: 'CS-CM-SPLIT-1', amount: 30000, consumedRefGrams: 3, goldCreditUsed: 21000, nonGoldCreditUsed: 9000 },
            { method: 'upi', amount: 10000 },
            { method: 'card', amount: 5000 }
        ]
    });
    const finalSplitMemo = db.creditMemos.find(m => m.id === 'cm-split');
    assert.equal(finalSplitMemo.balance, 0);
    assert.equal(finalSplitMemo.status, 'applied');

    // 7. Regression: Normal POS billing calculation on 14K, 18K, 22K & Mixed Gold+Diamond still returns valid GST & grandTotal
    const normalCart = await posOrderService.calculateCartPrice([
        { productId: 'prod-22k', quantity: 1 },
        { productId: 'prod-18k-ring', quantity: 1 }
    ], 'CS-PUNE');
    assert.ok(normalCart.summary.total > 0);
    assert.ok(normalCart.summary.gst > 0 || normalCart.summary.taxAmount > 0 || normalCart.summary.totalTax > 0);
});

test('Scenario 3, 10 & 16: Cross-Purity 22K Conversion (14K -> 22K & 22K -> 14K), Multi-Memo FIFO & Diamond Policy Block', async () => {
    // 1. Seed a 14K-only return invoice (5g 14K @ ₹4,500/g = ₹22,500 + ₹2,000 making + ₹735 GST = ₹25,235)
    db.posOrders.push({
        id: 'pos-14k-only', orderNumber: 'CS-INV-14K', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 24500, taxTotal: 735, discountTotal: 0, grandTotal: 25235,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 2 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push({
        id: 'poi-14k-only', posOrderId: 'pos-14k-only', productId: 'prod-14k', quantity: 1,
        unitPrice: 25235, metalRate: 4500, discount: 0, taxAmount: 735, totalPrice: 25235,
        metalType: 'Gold', purity: '14K', grossWeight: 5, netWeight: 5, stoneWeight: 0,
        billingMetalRate: 4500, metalValue: 22500, diamondCarat: 0, diamondValue: 0, otherStoneValue: 0,
        makingCharges: 2000, makingDiscount: 0, additionalCharges: 0, invoiceDiscountShare: 0, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    const ret14k = await salesReturnService.createReturn({
        idempotencyKey: 'idem-ret-14k-upward',
        channel: 'POS',
        orderId: 'pos-14k-only',
        approveInspectionNow: true,
        items: [{ orderItemId: 'poi-14k-only', returnMode: 'FULL' }]
    }, staffUser, 'CS-PUNE');

    // 5g of 14K = 5 * 14 / 22 = 3.1818g of 22K (2.9167g Pure 24K) @ ₹7,071.47/g
    assert.equal(ret14k.creditMemo.referencePurity, '22K');
    assert.equal(ret14k.creditMemo.lockedPureGrams, 2.9167);
    assert.equal(ret14k.creditMemo.lockedGrams, 3.1819);

    // Redeem 14K-normalized Credit Memo upward on a 22K necklace (12g @ market ₹8,200/g)
    const cart22k = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-22K', quantity: 1 }],
        'CS-PUNE',
        null,
        [ret14k.creditMemo.memoId]
    );
    assert.equal(cart22k.items[0].calculatedPrice.rateLock.referencePurity, '22K');
    assert.equal(cart22k.summary.goldLock.memos[0].consumedRefGrams, 3.1819);
    assert.equal(cart22k.summary.goldLock.memos[0].consumedValue, 25235);

    // 2. Redeem 22K-locked memo downward on a 14K pendant (5g 14K needs 5*14/22 = 3.1818g of 22K hold!)
    const cart14k = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-14K-PEND', quantity: 1 }],
        'CS-PUNE',
        null,
        [ret14k.creditMemo.memoId]
    );
    assert.ok(Math.abs(cart14k.summary.goldLock.memos[0].consumedRefGrams - 3.1818) < 0.0005);

    // 3. Multi-memo FIFO: combine an older ADVANCE memo + newer SALES_RETURN memo together on 12g 22K necklace
    const fifoAdv = {
        id: 'cm-fifo-adv', memoId: 'CS-CM-FIFO-ADV', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'ADVANCE', status: 'active', balance: 35000, originalAmount: 35000,
        isRateLocked: true, referencePurity: '22K', lockedGoldRate: 7000,
        lockedGrams: 5.0, remainingGrams: 5.0, lockedPureGrams: 4.5833, remainingPureGrams: 4.5833,
        createdAt: new Date(Date.now() - 5 * 86400000)
    };
    db.creditMemos.push(fifoAdv);
    const fifoCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-22K', quantity: 1 }],
        'CS-PUNE',
        null,
        ['CS-CM-FIFO-ADV', ret14k.creditMemo.memoId]
    );
    assert.equal(fifoCart.summary.goldLock.memos.length, 2);
    assert.equal(fifoCart.summary.goldLock.memos[0].memoId, 'CS-CM-FIFO-ADV');
    assert.equal(fifoCart.summary.goldLock.memos[0].consumedRefGrams, 5);
    assert.equal(fifoCart.summary.goldLock.memos[1].consumedRefGrams, 3.1819);

    // 4. Policy guard: Gold Return memo with redeemableOnDiamond=false cannot pay for Diamond-only ring
    ret14k.creditMemo.redeemableOnDiamond = false;
    const diaBlockedCart = await posOrderService.calculateCartPrice(
        [{ sku: 'SKU-NEW-DIA', quantity: 1 }],
        'CS-PUNE',
        null,
        [ret14k.creditMemo.memoId]
    );
    assert.equal(diaBlockedCart.summary.goldLock.memos[0].consumedValue, 0);
});

test('Scenario 7, 11 & 14: Pre-Verified Management OTP Flow, Invoice Discounts + Additional Charges + QC Mismatch Routing', async () => {
    // Seed invoice 17 with invoice-level discount + precious stones + additionalCharges, purchased 9 days ago
    db.posOrders.push({
        id: 'pos-17', orderNumber: 'CS-INV-017', storeId: 'store-pune', customerId: 'cust-1', staffId: 'staff-1',
        subTotal: 100000, taxTotal: 2700, discountTotal: 10000, grandTotal: 92700,
        status: 'completed', notes: '', createdAt: new Date(Date.now() - 9 * 86400000), updatedAt: new Date()
    });
    db.posOrderItems.push({
        id: 'poi-17', posOrderId: 'pos-17', productId: 'prod-mix', quantity: 1,
        unitPrice: 92700, metalRate: 6000, discount: 2000, taxAmount: 2700, totalPrice: 92700,
        metalType: 'Gold', purity: '18K', grossWeight: 10.5, netWeight: 10, stoneWeight: 0.5,
        billingMetalRate: 6000, metalValue: 60000, diamondCarat: 0.5, diamondValue: 25000, otherStoneValue: 3000,
        makingCharges: 10000, makingDiscount: 2000, additionalCharges: 2000, invoiceDiscountShare: 10000, gstRate: 3,
        returnedQty: 0, returnedWeight: 0, returnedDiamondCarat: 0, pricingSnapshot: {}
    });

    // Step 1: Request & verify Management OTP upfront (no password credentials required when Management OTP is verified!)
    const sent = await salesReturnService.requestReturnManagementOtp({ orderId: 'pos-17', channel: 'POS' }, staffUser);
    const verified = await salesReturnService.verifyReturnManagementOtp({ orderId: 'pos-17', channel: 'POS', otp: sent.otp }, staffUser);
    assert.equal(verified.verified, true);

    // Step 2: Create return with BARCODE_MISMATCH + QUARANTINED QC disposition using pre-verified cache
    const ret17 = await salesReturnService.createReturn({
        idempotencyKey: 'idem-17-preverified',
        channel: 'POS',
        orderId: 'pos-17',
        overrideReason: 'Pre-verified via Management OTP',
        approveInspectionNow: false,
        items: [{
            orderItemId: 'poi-17',
            returnMode: 'FULL',
            condition: 'BARCODE_MISMATCH',
            inspectedBarcode: 'WRONG-TAG-999',
            requestedDisposition: 'QUARANTINED'
        }]
    }, staffUser, 'CS-PUNE');

    assert.equal(ret17.salesReturn.isExceptionOverride, true);
    assert.equal(ret17.salesReturn.discountReversed, 10000);
    assert.equal(ret17.salesReturn.additionalCreditAmount, 2000);
    assert.equal(ret17.salesReturn.items[0].condition, 'BARCODE_MISMATCH');
    assert.equal(ret17.salesReturn.items[0].inspectionStatus, 'QUARANTINED');

    // Step 3: Later QC routes same item to SENT_FOR_REPAIR -> creates Repair voucher automatically
    const repaired = await salesReturnService.inspectReturn(ret17.salesReturn.id, {
        items: [{
            returnItemId: ret17.salesReturn.items[0].id,
            inspectionStatus: 'SENT_FOR_REPAIR',
            condition: 'DAMAGED',
            inspectionNotes: 'Re-prong setting required'
        }]
    }, staffUser);
    assert.equal(repaired.status, 'APPROVED');
    assert.ok(db.repairs.length >= 1);

    // Step 4: Verify lookup by return ID returns complete traceable details
    const fetched = await salesReturnService.getReturnById(ret17.salesReturn.id);
    assert.equal(fetched.id, ret17.salesReturn.id);
    assert.equal(fetched.creditMemo.memoId, ret17.creditMemo.memoId);
});

test('Scenario 3, 10 & 16: Side-by-Side ADVANCE vs SALES_RETURN Redemption Parity (22K, 18K, 14K, 24K Exclusion, Split & Restore)', async () => {
    // Seed a 24K coin product & 24K live rate to verify 24K exclusion parity
    db.products.push({
        id: 'prod-24k-coin', sku: 'SKU-24K-COIN', tagId: 'TAG-24K', name: '24K Gold Coin 5g',
        stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0,
        makingCharges: 500, makingChargeType: 'fixed', discount: 0,
        metalDetails: { metalType: 'Gold', purity: '24K', grossWeight: 5, netWeight: 5 }, stoneDetails: []
    });
    db.goldRates.push({ id: 'gr-24k', metal: 'gold', purity: '24K', ratePerGram: 8945, effectiveDate: new Date(), createdAt: new Date() });

    const advParityMemo = {
        id: 'cm-parity-adv', memoId: 'CS-CM-PAR-ADV', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'ADVANCE', status: 'active', balance: 35000, originalAmount: 35000,
        isRateLocked: true, referencePurity: '22K', lockedGoldRate: 7000,
        lockedGrams: 5.0, remainingGrams: 5.0, lockedPureGrams: 4.5833, remainingPureGrams: 4.5833,
        createdAt: new Date()
    };
    const retParityMemo = {
        id: 'cm-parity-ret', memoId: 'CS-CM-PAR-RET', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'SALES_RETURN', status: 'active', balance: 35000, originalAmount: 35000,
        goldCreditBalance: 35000, diamondCreditBalance: 0, makingCreditBalance: 0, taxCreditBalance: 0,
        redeemableOnGold: true, redeemableOnDiamond: true,
        isRateLocked: true, referencePurity: '22K', lockedGoldRate: 7000,
        lockedGrams: 5.0, remainingGrams: 5.0, lockedPureGrams: 4.5833, remainingPureGrams: 4.5833,
        returnMetadata: { breakdown: { goldCreditAmount: 35000, diamondCreditAmount: 0, makingCreditAmount: 0, taxAdjustmentAmount: 0 } },
        createdAt: new Date()
    };
    db.creditMemos.push(advParityMemo, retParityMemo);

    const stripMemoId = (rl) => ({ ...rl, breakdown: (rl.breakdown || []).map(({ memoId, ...rest }) => rest) });

    // 1. Parity on 22K 12g Necklace (partial lock 5g + excess 7g at today ₹8,200/g)
    const adv22 = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-22K', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-ADV']);
    const ret22 = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-22K', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-RET']);
    assert.deepEqual(stripMemoId(ret22.items[0].calculatedPrice.rateLock), stripMemoId(adv22.items[0].calculatedPrice.rateLock));
    assert.equal(ret22.items[0].calculatedPrice.rateUsed, adv22.items[0].calculatedPrice.rateUsed);
    assert.equal(ret22.items[0].calculatedPrice.metalValue, adv22.items[0].calculatedPrice.metalValue);
    assert.equal(ret22.summary.goldLock.memos[0].consumedRefGrams, adv22.summary.goldLock.memos[0].consumedRefGrams);
    assert.equal(ret22.summary.goldLock.memos[0].consumedValue, adv22.summary.goldLock.memos[0].consumedValue);

    // 2. Parity on 18K 6g Gold+Diamond Ring (22K -> 18K cross-purity conversion: 5g 22K covers 6g 18K -> 4.9091g 22K deducted)
    const adv18 = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-18K-GD-RING', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-ADV']);
    const ret18 = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-18K-GD-RING', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-RET']);
    assert.deepEqual(stripMemoId(ret18.items[0].calculatedPrice.rateLock), stripMemoId(adv18.items[0].calculatedPrice.rateLock));
    assert.equal(ret18.items[0].calculatedPrice.rateUsed, adv18.items[0].calculatedPrice.rateUsed);
    assert.equal(ret18.summary.goldLock.memos[0].consumedRefGrams, adv18.summary.goldLock.memos[0].consumedRefGrams);
    assert.equal(ret18.summary.goldLock.memos[0].remainingRefGrams, adv18.summary.goldLock.memos[0].remainingRefGrams);

    // 3. Parity on 14K 5g Pendant (22K -> 14K cross-purity conversion: 3.1818g 22K deducted, 1.8182g left)
    const adv14 = await posOrderService.calculateCartPrice([{ sku: 'SKU-14K-PEND', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-ADV']);
    const ret14 = await posOrderService.calculateCartPrice([{ sku: 'SKU-14K-PEND', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-RET']);
    assert.deepEqual(stripMemoId(ret14.items[0].calculatedPrice.rateLock), stripMemoId(adv14.items[0].calculatedPrice.rateLock));
    assert.equal(ret14.items[0].calculatedPrice.rateUsed, adv14.items[0].calculatedPrice.rateUsed);
    assert.equal(ret14.summary.goldLock.memos[0].consumedRefGrams, adv14.summary.goldLock.memos[0].consumedRefGrams);
    assert.equal(ret14.summary.goldLock.memos[0].remainingRefGrams, adv14.summary.goldLock.memos[0].remainingRefGrams);

    // 4. Parity on 24K Gold Coin: BOTH exclude 24K from gold rate lock
    const adv24 = await posOrderService.calculateCartPrice([{ sku: 'SKU-24K-COIN', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-ADV']);
    const ret24 = await posOrderService.calculateCartPrice([{ sku: 'SKU-24K-COIN', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-PAR-RET']);
    assert.equal(adv24.items[0].calculatedPrice.rateLock.appliedProductGrams, 0);
    assert.equal(ret24.items[0].calculatedPrice.rateLock.appliedProductGrams, 0);
    assert.equal(adv24.items[0].calculatedPrice.rateUsed, 8945);
    assert.equal(ret24.items[0].calculatedPrice.rateUsed, 8945);

    // 5. Two-step split redemption of SALES_RETURN hold (14K pendant first -> remaining 1.8182g used on 2nd purchase -> cancelled & restored)
    const ord1 = await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 25000, taxTotal: 750, grandTotal: 25750, skipCreditMemoOtp: true,
        items: [{ product: 'prod-14k', quantity: 1, price: 25750, totalAmount: 25750 }],
        payments: [
            {
                method: 'credit_memo',
                referenceId: 'CS-CM-PAR-RET',
                amount: ret14.summary.goldLock.memos[0].consumedValue,
                consumedRefGrams: ret14.summary.goldLock.memos[0].consumedRefGrams,
                goldCreditUsed: ret14.summary.goldLock.memos[0].goldCreditUsed,
                nonGoldCreditUsed: 0
            },
            { method: 'cash', amount: Number((25750 - ret14.summary.goldLock.memos[0].consumedValue).toFixed(2)) }
        ]
    });
    const midRetMemo = db.creditMemos.find(m => m.id === 'cm-parity-ret');
    assert.equal(midRetMemo.status, 'active');
    assert.ok(Math.abs(midRetMemo.remainingGrams - 1.8182) < 0.001);

    // Cancel ord1 -> full 5.0000g & ₹35,000 restored!
    await posOrderService.reverseCreditMemoRedemptionsForOrder(ord1.id, 1);
    const restoredRetMemo = db.creditMemos.find(m => m.id === 'cm-parity-ret');
    assert.equal(restoredRetMemo.balance, 35000);
    assert.equal(restoredRetMemo.remainingGrams, 5);
    assert.equal(restoredRetMemo.status, 'active');
});

test('Advance Credit Memo Full Balance Deduction: CS-CM-006 (₹5,000 / 2.000g on 1.48g Bill -> Deducts Full ₹5,000), Small Bill Cap & Multi-Memo FIFO', async () => {
    // Seed 1.48g 22K Bali product + small 0.20g 22K Nose Pin (< ₹5,000 bill)
    db.products.push(
        {
            id: 'prod-bali-148', sku: 'CS-GEN-GOL-G-755554', tagId: 'TAG-BALI-148', name: 'GOLD GENTS BALI SINGLE',
            stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0,
            makingCharges: 2668.44, makingChargeType: 'fixed', discount: 0,
            metalDetails: { metalType: 'Gold', purity: '22K', grossWeight: 1.48, netWeight: 1.48 }, stoneDetails: []
        },
        {
            id: 'prod-pin-020', sku: 'SKU-PIN-020', tagId: 'TAG-PIN-020', name: 'Small 22K Nose Pin 0.20g',
            stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0,
            makingCharges: 300, makingChargeType: 'fixed', discount: 0,
            metalDetails: { metalType: 'Gold', purity: '22K', grossWeight: 0.20, netWeight: 0.20 }, stoneDetails: []
        }
    );

    // CS-CM-TEST-006: ₹5,000 advance holding 2.000g (22K) @ ₹12,020/g
    db.creditMemos.push({
        id: 'cm-test-006', memoId: 'CS-CM-TEST-006', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'ADVANCE', status: 'active', balance: 5000, originalAmount: 5000,
        isRateLocked: true, referencePurity: '22K', lockedGoldRate: 12020,
        lockedGrams: 2.0, remainingGrams: 2.0, lockedPureGrams: 1.8333, remainingPureGrams: 1.8333,
        createdAt: new Date(Date.now() - 10000)
    });

    // 1. CS-CM-TEST-006 on 1.48g Bali: consumes 1.48g @ ₹12,020/g AND deducts FULL ₹5,000 (₹3,700 gold + ₹1,300 non-gold)
    const baliCart = await posOrderService.calculateCartPrice([{ sku: 'CS-GEN-GOL-G-755554', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-TEST-006']);
    assert.equal(baliCart.summary.goldLock.memos[0].consumedRefGrams, 1.48);
    assert.equal(baliCart.summary.goldLock.memos[0].consumedValue, 5000);
    assert.equal(baliCart.summary.goldLock.memos[0].goldCreditUsed, 3700);
    assert.equal(baliCart.summary.goldLock.memos[0].nonGoldCreditUsed, 1300);
    assert.equal(baliCart.summary.goldLock.memos[0].remainingBalance, 0);

    // 2. Complete order with full ₹5,000 -> CS-CM-TEST-006 closes cleanly (balance=0, remainingGrams=0, status=applied)
    const netPayable = Number((baliCart.summary.total - 5000).toFixed(2));
    const ordBali = await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: baliCart.summary.subtotal, taxTotal: baliCart.summary.gst, grandTotal: baliCart.summary.total, skipCreditMemoOtp: true,
        items: [{ product: 'prod-bali-148', quantity: 1, price: baliCart.summary.total, totalAmount: baliCart.summary.total }],
        payments: [
            { method: 'credit_memo', referenceId: 'CS-CM-TEST-006', amount: 5000, consumedRefGrams: 1.48, goldCreditUsed: 3700, nonGoldCreditUsed: 1300 },
            { method: 'cash', amount: netPayable }
        ]
    });
    const closedMemo = db.creditMemos.find(m => m.id === 'cm-test-006');
    assert.equal(closedMemo.balance, 0);
    assert.equal(closedMemo.remainingGrams, 0);
    assert.equal(closedMemo.status, 'applied');

    // Cancel order -> restores ₹5,000 & 2.000g cleanly
    await posOrderService.reverseCreditMemoRedemptionsForOrder(ordBali.id, 1);
    assert.equal(closedMemo.balance, 5000);
    assert.equal(closedMemo.remainingGrams, 2);
    assert.equal(closedMemo.status, 'active');

    // 3. Small bill (< ₹5,000) caps deduction at bill total and preserves leftover balance
    const smallCart = await posOrderService.calculateCartPrice([{ sku: 'SKU-PIN-020', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-TEST-006']);
    assert.equal(smallCart.summary.goldLock.memos[0].consumedValue, smallCart.summary.total);
    assert.equal(smallCart.summary.goldLock.memos[0].remainingBalance, Number((5000 - smallCart.summary.total).toFixed(2)));

    // 4. Multi-memo FIFO: CS-CM-TEST-006 (₹5k) + CS-CM-TEST-006B (₹5k) on Bali bill -> both deduct ₹5k (total ₹10,000)
    db.creditMemos.push({
        id: 'cm-test-006b', memoId: 'CS-CM-TEST-006B', customerId: 'cust-1', storeId: 'store-pune',
        memoCategory: 'ADVANCE', status: 'active', balance: 5000, originalAmount: 5000,
        isRateLocked: true, referencePurity: '22K', lockedGoldRate: 12020,
        lockedGrams: 2.0, remainingGrams: 2.0, lockedPureGrams: 1.8333, remainingPureGrams: 1.8333,
        createdAt: new Date()
    });
    const twoMemoCart = await posOrderService.calculateCartPrice([{ sku: 'CS-GEN-GOL-G-755554', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-TEST-006', 'CS-CM-TEST-006B']);
    assert.equal(twoMemoCart.summary.goldLock.totalAdvanceDeduction, 10000);

    // 5. Above hold weight (3.000g > 2.000g held): first 2.000g @ locked ₹12,020/g + excess 1.000g @ today's current 22K rate (₹5,800/g) + full ₹5,000 deducted!
    db.products.push({
        id: 'prod-3g-22k', sku: 'SKU-3G-22K', tagId: 'TAG-3G-22K', name: '3g 22K Ring',
        stock: 5, status: 'active', internalState: 'AVAILABLE', gstRate: 3, wastage: 0,
        makingCharges: 1000, makingChargeType: 'fixed', discount: 0,
        metalDetails: { metalType: 'Gold', purity: '22K', grossWeight: 3.0, netWeight: 3.0 }, stoneDetails: []
    });
    const overHoldCart = await posOrderService.calculateCartPrice([{ sku: 'SKU-3G-22K', quantity: 1 }], 'CS-PUNE', null, ['CS-CM-TEST-006']);
    assert.equal(overHoldCart.items[0].calculatedPrice.rateLock.appliedProductGrams, 2);
    assert.equal(overHoldCart.items[0].calculatedPrice.rateLock.remainingProductGrams, 1);
    assert.equal(overHoldCart.items[0].calculatedPrice.currentPurityRate, 5800);
    assert.equal(overHoldCart.items[0].calculatedPrice.metalValue, Number((2 * 12020 + 1 * 5800).toFixed(2)));
    assert.equal(overHoldCart.summary.goldLock.memos[0].consumedValue, 5000);
});

test('Admin deleteOrder Credit Memo Restore: No Double-Restore After Cancel & Strict originalAmount Cap', async () => {
    const adminService = require('../modules/admin/admin.service');

    // 1. Order redeems ₹5,000 from CS-CM-TEST-006 -> cancelled (restores ₹5,000) -> then deleted in Admin
    const ord = await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 20458.04, taxTotal: 613.74, grandTotal: 21071.78, skipCreditMemoOtp: true,
        items: [{ product: 'prod-bali-148', quantity: 1, price: 21071.78, totalAmount: 21071.78 }],
        payments: [
            { method: 'credit_memo', referenceId: 'CS-CM-TEST-006', amount: 5000, consumedRefGrams: 1.48, goldCreditUsed: 3700, nonGoldCreditUsed: 1300 },
            { method: 'cash', amount: 16071.78 }
        ]
    });
    const memo = db.creditMemos.find(m => m.id === 'cm-test-006');
    assert.equal(memo.balance, 0);

    // Cancel first -> restores ₹5,000 & 2.000g, marks redemption REVERSED
    await posOrderService.reverseCreditMemoRedemptionsForOrder(ord.id, 1);
    assert.equal(memo.balance, 5000);

    // Admin deletes the already-cancelled order -> MUST NOT double-restore to ₹10,000!
    await adminService.deleteOrder(ord.id, 'mgr-1');
    assert.equal(memo.balance, 5000);
    assert.equal(memo.remainingGrams, 2);

    // 2. Direct Admin delete of an active (un-cancelled) order -> restores ₹5,000 cleanly & marks REVERSED
    const ord2 = await posOrderService.createOrder({
        shop_id: 'CS-PUNE', customerId: 'cust-1', billedBy: 'staff-1',
        subTotal: 20458.04, taxTotal: 613.74, grandTotal: 21071.78, skipCreditMemoOtp: true,
        items: [{ product: 'prod-bali-148', quantity: 1, price: 21071.78, totalAmount: 21071.78 }],
        payments: [
            { method: 'credit_memo', referenceId: 'CS-CM-TEST-006', amount: 5000, consumedRefGrams: 1.48, goldCreditUsed: 3700, nonGoldCreditUsed: 1300 },
            { method: 'cash', amount: 16071.78 }
        ]
    });
    assert.equal(memo.balance, 0);
    await adminService.deleteOrder(ord2.id, 'mgr-1');
    assert.equal(memo.balance, 5000);
    assert.equal(memo.remainingGrams, 2);
    assert.equal(memo.status, 'active');

    // 3. Legacy notes-only order (no CreditMemoRedemption rows) -> capped strictly at originalAmount (₹5,000)
    db.posOrders.push({
        id: 'pos-legacy-cap', orderNumber: 'CS-INV-LEG-1', storeId: 'store-pune',
        customerId: 'cust-1', grandTotal: 21071.78, status: 'completed',
        notes: 'PAYMENT_REF:credit_memo:CS-CM-TEST-006:5000',
        createdAt: new Date(), updatedAt: new Date()
    });
    await adminService.deleteOrder('pos-legacy-cap', 'mgr-1');
    assert.equal(memo.balance, 5000);
});

test('Gold Scheme Redemption: Hold Gold @ Avg Rate + Rest Gold @ Today Rate, GST on Complete Price, ONLY Making Discount Deducted AFTER GST (Normal Billing Untouched)', async () => {
    // Seed a matured 22K Gold Scheme: 5.000g accumulated @ avg rate ₹7,000/g (₹35,000 paid)
    db.schemes = db.schemes || [];
    db.schemes.push({
        id: 'sch-post-gst-1', schemeId: 'CS-SCH-PGST-1', customerId: 'cust-1', shopId: 'CS-PUNE',
        schemeType: 'GOLD', purity: '22K', status: 'matured',
        monthlyInstallment: 3500, totalMonths: 10, totalPaid: 35000,
        accumulatedGrams: 5.0, remainingGrams: 5.0, weightedAverageRate: 7000,
        startDate: new Date(Date.now() - 340 * 24 * 60 * 60 * 1000),
        notes: JSON.stringify({ goldMakingDiscountFull: 100 }),
        createdAt: new Date(Date.now() - 340 * 24 * 60 * 60 * 1000)
    });

    // 1. Gold Scheme on 12g 22K Necklace (SKU-NEW-22K, today's rate ₹5,800/g, making ₹500/g on gross 12g = ₹6,000)
    const schCart = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-22K', quantity: 1 }], 'CS-PUNE', null, null, ['CS-SCH-PGST-1']);
    const cp = schCart.items[0].calculatedPrice;
    const expectedHoldVal = 5 * 7000; // 35,000
    const expectedRestVal = 7 * 5800; // 40,600
    const expectedMetal = expectedHoldVal + expectedRestVal; // 75,600
    const expectedMaking = 12 * 500; // 6,000 (on gross weight)
    const expectedSubtotal = expectedMetal + expectedMaking; // 81,600
    const expectedGst = Number((expectedSubtotal * 0.03).toFixed(2)); // 2,448.00
    const expectedHoldMakingDiscount = Number(((5 / 12) * expectedMaking).toFixed(2)); // 2,500.00 (5g hold gold ONLY)
    const expectedFinal = Number((expectedSubtotal + expectedGst - expectedHoldMakingDiscount - expectedHoldVal).toFixed(2)); // 46,548.00

    assert.equal(cp.metalValue, expectedMetal);
    assert.equal(cp.makingCharge, expectedMaking);
    assert.equal(cp.discountAmount, expectedHoldMakingDiscount);
    assert.equal(cp.subtotal, expectedSubtotal);
    assert.equal(cp.gst, expectedGst);
    assert.equal(cp.finalTotal, expectedFinal);
    assert.equal(cp.rateUsed, Number(((cp.currentPurityRate + 7000) / 2).toFixed(2))); // (current + scheme avg) / 2

    // 2. Normal billing on same SKU-NEW-22K stays 100% untouched
    const normalCart = await posOrderService.calculateCartPrice([{ sku: 'SKU-NEW-22K', quantity: 1 }], 'CS-PUNE');
    const ncp = normalCart.items[0].calculatedPrice;
    assert.equal(ncp.metalValue, Number((12 * ncp.currentPurityRate).toFixed(2)));
    assert.equal(ncp.finalTotal, Number((ncp.subtotal + ncp.gst).toFixed(2)));
});
