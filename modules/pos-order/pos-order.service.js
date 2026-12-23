const prisma = require('../../config/prisma');
const { Prisma } = require('@prisma/client');
const Decimal = Prisma.Decimal;
const loyaltyService = require('../user/loyalty.service');
const inventoryService = require('../product/inventory.service');
const cashbookService = require('../accounting/cashbook.service');
const ledgerService = require('../accounting/customer-ledger.service');
const { sendEmail } = require('../../jobs/email.job');
const { generatePOSBillEmail } = require('../../utils/emailTemplates');
const pricingService = require('../product/pricing.service');
const { validateAndCheckDuplicateUtr, findDuplicateUtr } = require('../../utils/utrValidator');
const { generateInvoiceNumber } = require('../../utils/invoiceNumberGenerator');
const ApiError = require('../../utils/ApiError');

const { parseKarat, toPureGoldGrams, convertGoldQuantity } = require('../../utils/purityHelper');

const MAX_RETRIES = 3;

const toDecimal = (val, def = 0) => {
    if (val === null || val === undefined || val === '') return new Decimal(def);
    try {
        return new Decimal(val);
    } catch {
        return new Decimal(def);
    }
};

const roundTo2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;
const roundTo3 = (num) => Math.round((Number(num) + Number.EPSILON) * 1000) / 1000;
const roundTo4 = (num) => Math.round((Number(num) + Number.EPSILON) * 10000) / 10000;
const roundTo6 = (num) => Math.round((Number(num) + Number.EPSILON) * 1000000) / 1000000;

/**
 * Calculate the exact price of a POS cart based on live rates and dynamic credit memo rate locking
 */
const calculateCartPrice = async (items, storeId, lockedGoldRate = null, creditMemoRef = null, schemeRef = null) => {
    let cartGrossSubtotal = new Decimal(0);
    let cartSubtotal = new Decimal(0);
    let cartGst = new Decimal(0);
    let cartTotal = new Decimal(0);
    const calculatedItems = [];

    // 1. Resolve active Credit Memos (supports single ID, array of IDs, or comma-separated string)
    let memoLookupIds = [];
    if (Array.isArray(creditMemoRef)) {
        memoLookupIds = creditMemoRef.map(id => String(id).trim()).filter(Boolean);
    } else if (typeof creditMemoRef === 'string' && creditMemoRef.trim()) {
        memoLookupIds = creditMemoRef.split(',').map(id => id.trim()).filter(Boolean);
    } else if (typeof lockedGoldRate === 'string' && isNaN(Number(lockedGoldRate)) && lockedGoldRate.trim()) {
        memoLookupIds = [lockedGoldRate.trim()];
    }

    let activeMemos = [];
    let salesReturnMonetaryMemos = [];
    if (memoLookupIds.length > 0) {
        const foundMemos = await prisma.creditMemo.findMany({
            where: {
                OR: [
                    { memoId: { in: memoLookupIds } },
                    { id: { in: memoLookupIds } }
                ],
                status: { not: 'cancelled' }
            },
            orderBy: { createdAt: 'asc' } // Deterministic FIFO allocation
        });

        for (const m of foundMemos) {
            if (m && !activeMemos.some(am => am.id === m.id) && !salesReturnMonetaryMemos.some(sm => sm.id === m.id)) {
                if (m.expiresAt && new Date(m.expiresAt) < new Date()) continue;
                const memoCategory = m.memoCategory || 'ADVANCE';
                const refPurity = m.referencePurity || m.exchangePurity || '22K';
                const rate = toDecimal(m.lockedGoldRate || 0);
                const balance = toDecimal(m.balance || 0);
                let grams = new Decimal(0);
                if (m.remainingGrams !== null && m.remainingGrams !== undefined) {
                    grams = toDecimal(m.remainingGrams);
                } else if (m.lockedGrams !== null && m.lockedGrams !== undefined) {
                    grams = toDecimal(m.lockedGrams);
                } else if (rate.gt(0)) {
                    grams = balance.dividedBy(rate);
                }

                const goldBal = toDecimal(m.goldCreditBalance || 0);
                const nonGoldBal = Decimal.max(
                    0,
                    toDecimal(m.diamondCreditBalance || 0)
                        .plus(toDecimal(m.makingCreditBalance || 0))
                        .plus(toDecimal(m.taxCreditBalance || 0))
                );

                const rawBuckets = Array.isArray(m.returnMetadata?.purityBuckets) ? m.returnMetadata.purityBuckets : [];
                const purityBuckets = rawBuckets.length > 0
                    ? rawBuckets.map(b => ({
                        purity: String(b.purity || refPurity).trim().toUpperCase(),
                        grams: toDecimal(b.grams || 0),
                        remainingGrams: toDecimal(b.remainingGrams ?? b.grams ?? 0),
                        rate: toDecimal(b.rate || rate),
                        amount: toDecimal(b.amount || 0),
                        remainingAmount: toDecimal(b.remainingAmount ?? b.amount ?? 0),
                        consumedGrams: new Decimal(0),
                        consumedValue: new Decimal(0)
                    }))
                    : (memoCategory === 'SALES_RETURN' && grams.gt(0) && rate.gt(0)
                        ? [{
                            purity: String(refPurity).trim().toUpperCase(),
                            grams,
                            remainingGrams: grams,
                            rate,
                            amount: goldBal.gt(0) ? goldBal : grams.times(rate),
                            remainingAmount: goldBal.gt(0) ? goldBal : grams.times(rate),
                            consumedGrams: new Decimal(0),
                            consumedValue: new Decimal(0)
                        }]
                        : []);

                if (grams.gt(0) && rate.gt(0) && balance.gt(0) && (memoCategory !== 'SALES_RETURN' || m.redeemableOnGold !== false)) {
                    const refKarat = toDecimal(parseKarat(refPurity));
                    const pureGrams = grams.times(refKarat).dividedBy(24);
                    const origAmt = toDecimal(m.originalAmount || balance);
                    activeMemos.push({
                        id: m.id,
                        memoId: m.memoId,
                        memoCategory,
                        referencePurity: refPurity,
                        refKarat: refKarat,
                        lockedRate: rate,
                        balance: balance,
                        originalAmount: origAmt,
                        goldCreditBalance: goldBal,
                        nonGoldCreditBalance: nonGoldBal.gt(0) ? nonGoldBal : Decimal.max(0, balance.minus(goldBal)),
                        redeemableOnGold: m.redeemableOnGold !== false,
                        redeemableOnDiamond: m.redeemableOnDiamond !== false,
                        purityBuckets,
                        initialGrams: grams,
                        availableGrams: new Decimal(grams),
                        initialPureGrams: pureGrams,
                        availablePureGold: new Decimal(pureGrams),
                        consumedGrams: new Decimal(0),
                        consumedValue: new Decimal(0),
                        createdAt: m.createdAt
                    });
                } else if (memoCategory === 'SALES_RETURN' && balance.gt(0)) {
                    salesReturnMonetaryMemos.push({
                        id: m.id,
                        memoId: m.memoId,
                        memoCategory,
                        referencePurity: refPurity,
                        lockedRate: rate,
                        balance,
                        originalAmount: toDecimal(m.originalAmount || balance),
                        goldCreditBalance: goldBal,
                        nonGoldCreditBalance: nonGoldBal.gt(0) ? nonGoldBal : Decimal.max(0, balance.minus(goldBal)),
                        redeemableOnGold: m.redeemableOnGold !== false,
                        redeemableOnDiamond: m.redeemableOnDiamond !== false,
                        initialGrams: grams,
                        availableGrams: new Decimal(grams),
                        consumedGrams: new Decimal(0),
                        consumedValue: new Decimal(0),
                        createdAt: m.createdAt
                    });
                }
            }
        }
    }

    // Fallback for manual legacy rate override without memo
    if (activeMemos.length === 0 && lockedGoldRate && !isNaN(Number(lockedGoldRate)) && Number(lockedGoldRate) > 0) {
        const legacyRate = toDecimal(lockedGoldRate);
        const legacyGrams = new Decimal(999999);
        const legacyPureGrams = legacyGrams.times(22).dividedBy(24);
        activeMemos.push({
            id: 'legacy-override',
            memoId: 'Rate Override',
            referencePurity: '22K',
            refKarat: new Decimal(22),
            lockedRate: legacyRate,
            balance: new Decimal(999999999),
            initialGrams: legacyGrams,
            availableGrams: new Decimal(legacyGrams),
            initialPureGrams: legacyPureGrams,
            availablePureGold: new Decimal(legacyPureGrams),
            consumedGrams: new Decimal(0),
            consumedValue: new Decimal(0)
        });
    }

    // 2. Resolve active Schemes (supports single ID, array of IDs, or comma-separated string)
    let schemeLookupIds = [];
    if (Array.isArray(schemeRef)) {
        schemeLookupIds = schemeRef.map(id => String(id).trim()).filter(Boolean);
    } else if (typeof schemeRef === 'string' && schemeRef.trim()) {
        schemeLookupIds = schemeRef.split(',').map(id => id.trim()).filter(Boolean);
    }

    let activeSchemes = [];
    if (schemeLookupIds.length > 0) {
        const foundSchemes = await prisma.scheme.findMany({
            where: {
                OR: [
                    { schemeId: { in: schemeLookupIds } },
                    { id: { in: schemeLookupIds } }
                ],
                status: { notIn: ['closed', 'cancelled'] }
            },
            orderBy: { createdAt: 'asc' }
        });

        for (const s of foundSchemes) {
            const monthlyInst = toDecimal(s.monthlyInstallment || 1);
            const totalPaid = toDecimal(s.totalPaid || 0);
            const totalMonths = Number(s.totalMonths || 11);
            const paidInstallmentCount = Math.min(totalMonths, Math.floor(totalPaid.dividedBy(monthlyInst.gt(0) ? monthlyInst : 1).toNumber()));

            const enrollmentDate = new Date(s.startDate || s.createdAt);
            const daysSinceEnrollment = Math.floor((new Date() - enrollmentDate) / (1000 * 60 * 60 * 24));

            // Strict Non-Overlapping Duration Tiers
            let isFullTenure = false;
            let isHalfTenure = false;
            let isPast365Days = false;
            let isUnder6Months = false;

            if (s.status === 'matured' || s.status === 'completed' || (daysSinceEnrollment >= 330 && daysSinceEnrollment <= 365 && paidInstallmentCount >= totalMonths)) {
                isFullTenure = true;
            } else if (daysSinceEnrollment > 365) {
                isPast365Days = true;
            } else if (daysSinceEnrollment >= 180 && daysSinceEnrollment < 330 && paidInstallmentCount >= Math.ceil(totalMonths / 2)) {
                isHalfTenure = true;
            } else {
                isUnder6Months = true;
            }

            let metadata = {};
            try {
                if (s.notes && s.notes.trim().startsWith('{')) {
                    metadata = JSON.parse(s.notes);
                }
            } catch (e) {}

            let makingDiscountPercent = 0;
            let diamondDiscountPercent = 0;
            let diamondMakingDiscountPercent = 0;

            if (s.schemeType === 'GOLD') {
                if (isFullTenure) makingDiscountPercent = Number(metadata.goldMakingDiscountFull || metadata.goldMakingDiscountUpToFull || 100);
                else if (isHalfTenure) makingDiscountPercent = Number(metadata.goldMakingDiscountUpToHalf || 50);
                else makingDiscountPercent = 0;
            } else if (s.schemeType === 'DIAMOND') {
                if (isFullTenure) {
                    diamondDiscountPercent = Number(metadata.diamondFlatDiscountFull || 40);
                    diamondMakingDiscountPercent = Number(metadata.diamondMakingFlatDiscountFull || metadata.diamondMakingDiscountFull || 40);
                } else if (isHalfTenure) {
                    diamondDiscountPercent = Number(metadata.diamondFlatDiscountHalf || 20);
                    diamondMakingDiscountPercent = Number(metadata.diamondMakingFlatDiscountHalf || metadata.diamondMakingDiscountHalf || 20);
                }
            }

            const totalAccum = toDecimal(s.accumulatedGrams || 0);
            const alreadyRedeemed = toDecimal(s.redeemedGrams || 0);
            const availableGrams = s.remainingGrams != null ? toDecimal(s.remainingGrams) : Decimal.max(0, totalAccum.minus(alreadyRedeemed));
            const weightedAverageRate = (s.weightedAverageRate && Number(s.weightedAverageRate) > 0)
                ? toDecimal(s.weightedAverageRate)
                : (totalAccum.gt(0) && totalPaid.gt(0) ? totalPaid.dividedBy(totalAccum) : new Decimal(0));

            activeSchemes.push({
                id: s.id,
                schemeId: s.schemeId,
                schemeType: s.schemeType,
                purity: s.purity || '22K',
                refKarat: toDecimal(parseKarat(s.purity || '22K')),
                initialGrams: availableGrams,
                availableGrams: new Decimal(availableGrams),
                weightedAverageRate,
                consumedGrams: new Decimal(0),
                consumedValue: new Decimal(0),
                daysSinceEnrollment,
                makingDiscountPercent,
                diamondDiscountPercent,
                diamondMakingDiscountPercent
            });
        }
    }

    let totalLockedGoldValue = new Decimal(0);
    let totalCustomerSavings = new Decimal(0);

    // 3. Pre-scan all items to classify products and calculate cart pure gold requirements (Pass 1)
    const preparedItems = [];
    let totalCartPureGoldRequirement = new Decimal(0);

    for (const item of items) {
        const productData = await prisma.product.findFirst({
            where: {
                OR: [
                    { sku: item.sku },
                    { huid: item.sku }
                ]
            },
            include: { metalDetails: true, stoneDetails: true }
        });

        if (!productData) {
            throw require('../../utils/ApiError').notFound(`Product not found for SKU: ${item.sku}`);
        }

        const metalDetails = productData.metalDetails;
        const stoneDetails = productData.stoneDetails;
        const grossWeight = metalDetails?.grossWeight ? Number(metalDetails.grossWeight) : (productData.grossWeight ? Number(productData.grossWeight) : 0);
        let totalStoneWeight = 0;
        let dynamicDiamondValue = 0;
        let dynamicOtherStoneValue = 0;
        let hasDiamonds = false;

        // 1. Calculate Stone Weight and Value (separating Diamonds vs Precious Stones)
        if (stoneDetails && stoneDetails.length > 0) {
            for (let stone of stoneDetails) {
                let caratVal = stone.carat ? parseFloat(stone.carat) : 0;
                if (caratVal > 0) {
                    stone.netWeight = roundTo3(caratVal * 0.200);
                }
                const stoneWeightGrams = stone.netWeight ? Number(stone.netWeight) : 0;
                totalStoneWeight += stoneWeightGrams;

                let rate = stone.rate ? Number(stone.rate) : 0;
                if (String(stone.stoneType || '').trim().toLowerCase() === 'diamond') {
                    hasDiamonds = true;
                    const query = {
                        cut: stone.cut || 'All',
                        color: stone.color || 'All',
                        clarity: stone.clarity || 'All'
                    };
                    let diamondRateDoc = await prisma.diamondRate.findFirst({
                        where: query,
                        orderBy: { effectiveDate: 'desc' }
                    });
                    if (!diamondRateDoc) {
                        diamondRateDoc = await prisma.diamondRate.findFirst({
                            where: { cut: 'All', color: 'All', clarity: 'All' },
                            orderBy: { effectiveDate: 'desc' }
                        });
                    }
                    if (diamondRateDoc) {
                        rate = Number(diamondRateDoc.ratePerCarat);
                    }
                    const calculationCarat = caratVal > 0 ? caratVal : (stoneWeightGrams / 0.200);
                    dynamicDiamondValue += calculationCarat * rate;
                } else {
                    if (caratVal > 0) {
                        dynamicOtherStoneValue += caratVal * rate;
                    } else {
                        dynamicOtherStoneValue += stoneWeightGrams * rate;
                    }
                }
            }
        }

        const manualStoneCharges = productData.stoneCharges ? Number(productData.stoneCharges) : 0;
        const dynamicStoneValue = dynamicDiamondValue + dynamicOtherStoneValue;
        let stoneValue = roundTo2(dynamicStoneValue > 0 ? dynamicStoneValue : manualStoneCharges);
        let diamondValue = roundTo2(dynamicStoneValue > 0 ? dynamicDiamondValue : (hasDiamonds ? manualStoneCharges : 0));
        let otherStoneValue = roundTo2(dynamicStoneValue > 0 ? dynamicOtherStoneValue : (hasDiamonds ? 0 : manualStoneCharges));

        const activeDiamondScheme = activeSchemes.find(s => s.schemeType === 'DIAMOND' && s.diamondDiscountPercent > 0);
        let diamondDiscountAmount = 0;
        if (activeDiamondScheme && diamondValue > 0 && hasDiamonds) {
            diamondDiscountAmount = roundTo2(diamondValue * (activeDiamondScheme.diamondDiscountPercent / 100));
            diamondValue = Math.max(0, roundTo2(diamondValue - diamondDiscountAmount));
            stoneValue = roundTo2(diamondValue + otherStoneValue);
        }

        // 2. Authoritative Product Classification:
        // Case A (Gold-only)
        // Case B (Diamond-only: eligibleGoldWeight = 0, Credit Memo allocation = 0, Diamond value unchanged)
        // Case C (Gold jewellery containing diamonds: eligibleGoldWeight = net metal weight, diamond value separate)
        const hasMetal = Boolean(metalDetails && metalDetails.metalType);
        const rawMetalType = hasMetal ? String(metalDetails.metalType).trim().toLowerCase() : '';
        const isGoldMetal = rawMetalType === 'gold';
        const productPurity = (hasMetal && metalDetails.purity) ? String(metalDetails.purity).trim() : '22K';
        const prodKarat = toDecimal(parseKarat(productPurity));

        let netWeight = 0;
        let eligibleGoldWeight = new Decimal(0);
        let productPureGoldReq = new Decimal(0);

        if (isGoldMetal) {
            if (metalDetails?.netWeight && Number(metalDetails.netWeight) > 0) {
                netWeight = Number(metalDetails.netWeight);
            } else if (grossWeight > 0) {
                netWeight = roundTo3(Math.max(0, grossWeight - totalStoneWeight));
            }
            const qty = Number(item.quantity) || 1;
            eligibleGoldWeight = toDecimal(netWeight).times(qty);
            productPureGoldReq = eligibleGoldWeight.times(prodKarat).dividedBy(24);
            totalCartPureGoldRequirement = totalCartPureGoldRequirement.plus(productPureGoldReq);
        } else {
            // Diamond-only or non-gold: eligible gold weight is strictly ZERO!
            netWeight = 0;
            eligibleGoldWeight = new Decimal(0);
            productPureGoldReq = new Decimal(0);
        }

        // Fetch latest live approved rate for this product's purity
        let currentPurityRate = toDecimal(0);
        if (isGoldMetal) {
            const currentRateDoc = await prisma.goldRate.findFirst({
                where: {
                    metal: 'gold',
                    purity: {
                        equals: productPurity,
                        mode: 'insensitive'
                    }
                },
                orderBy: [
                    { effectiveDate: 'desc' },
                    { createdAt: 'desc' }
                ]
            });

            if (currentRateDoc) {
                currentPurityRate = toDecimal(currentRateDoc.ratePerGram);
            } else {
                // Fallback: derive from 22K base rate
                const base22k = await prisma.goldRate.findFirst({
                    where: { metal: 'gold', purity: { equals: '22K', mode: 'insensitive' } },
                    orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }]
                });
                if (base22k) {
                    currentPurityRate = toDecimal(base22k.ratePerGram).times(prodKarat).dividedBy(22);
                }
            }
        }

        preparedItems.push({
            item,
            productData,
            metalDetails,
            stoneDetails,
            grossWeight,
            totalStoneWeight,
            stoneValue,
            diamondValue,
            otherStoneValue,
            hasDiamonds,
            isGoldMetal,
            rawMetalType,
            productPurity,
            prodKarat,
            netWeight,
            eligibleGoldWeight,
            productPureGoldReq,
            currentPurityRate,
            qty: Number(item.quantity) || 1
        });
    }

    // 4. Sort Prepared Items: High-Karat eligible gold jewellery first (22K -> 18K -> 14K; 24K excluded), then non-eligible/non-gold items
    preparedItems.forEach((p, idx) => { p.originalIndex = idx; });
    preparedItems.sort((a, b) => {
        const aGold = (a.isGoldMetal && a.eligibleGoldWeight.gt(0) && a.prodKarat.lte(22)) ? a.prodKarat.toNumber() : -1;
        const bGold = (b.isGoldMetal && b.eligibleGoldWeight.gt(0) && b.prodKarat.lte(22)) ? b.prodKarat.toNumber() : -1;
        if (bGold !== aGold) return bGold - aGold;
        return a.originalIndex - b.originalIndex;
    });

    for (const m of activeMemos) {
        if (!m.availablePureGold) {
            m.availablePureGold = m.availableGrams.times(m.refKarat).dividedBy(24);
        }
    }

    // 5. Calculate Line Items with High-Karat First Allocation & Multi-Memo FIFO Consumption (Pass 2)
    for (const pItem of preparedItems) {
        const { item, productData, grossWeight, netWeight, stoneValue, hasDiamonds, isGoldMetal, productPurity, prodKarat, eligibleGoldWeight, currentPurityRate, qty } = pItem;
        const totalItemGoldWeight = eligibleGoldWeight;

        let metalValue = new Decimal(0);
        let rateUsed = currentPurityRate.toNumber();
        let appliedProductGrams = new Decimal(0);
        let remainingProductGrams = new Decimal(totalItemGoldWeight);
        let lockedPortionValue = new Decimal(0);
        let remainingPortionValue = new Decimal(0);
        let itemSavings = new Decimal(0);
        const itemConsumedBreakdown = [];

        // Apply Credit Memo allocation: Only 22K and below (22K -> 18K -> 14K); 24K is excluded
        if (isGoldMetal && totalItemGoldWeight.gt(0) && prodKarat.lte(22) && activeMemos.some(m => m.availablePureGold && m.availablePureGold.gt(0))) {
            let neededPureGold = new Decimal(pItem.productPureGoldReq);
            let neededExactGrams = new Decimal(totalItemGoldWeight);
            const upperProdPurity = String(productPurity || '').trim().toUpperCase();

            for (const memo of activeMemos) {
                // Unified Purity & 22K Normalization + 24K Pure Gold cross-purity logic for ADVANCE, GOLD_EXCHANGE & SALES_RETURN
                if (memo.availablePureGold.lte(0) || neededPureGold.lte(0)) continue;

                const fundPureGold = Decimal.min(memo.availablePureGold, neededPureGold);
                if (fundPureGold.lte(0)) continue;

                memo.availablePureGold = Decimal.max(0, memo.availablePureGold.minus(fundPureGold));
                neededPureGold = Decimal.max(0, neededPureGold.minus(fundPureGold));

                // Converted reference grams from this memo (22K benchmark for ADVANCE & SALES_RETURN):
                const refGramsConsumed = Decimal.min(memo.availableGrams, fundPureGold.times(24).dividedBy(memo.refKarat));
                memo.availableGrams = Decimal.max(0, memo.availableGrams.minus(refGramsConsumed));
                if (memo.availableGrams.lte(0.0001)) {
                    memo.availableGrams = new Decimal(0);
                    memo.availablePureGold = new Decimal(0);
                }
                memo.consumedGrams = memo.consumedGrams.plus(refGramsConsumed);

                // Converted product grams covered:
                const applyGrams = fundPureGold.times(24).dividedBy(prodKarat);
                neededExactGrams = Decimal.max(0, neededExactGrams.minus(applyGrams));

                const memoPortionValue = refGramsConsumed.times(memo.lockedRate);
                memo.consumedValue = memo.consumedValue.plus(memoPortionValue);

                lockedPortionValue = lockedPortionValue.plus(memoPortionValue);
                appliedProductGrams = appliedProductGrams.plus(applyGrams);

                const effectiveKaratRate = Number((memo.lockedRate.times(prodKarat).dividedBy(memo.refKarat)).toFixed(2));

                itemConsumedBreakdown.push({
                    memoId: memo.memoId,
                    referencePurity: memo.referencePurity,
                    lockedRate: Number(memo.lockedRate.toFixed(2)),
                    effectiveKaratRate: effectiveKaratRate,
                    appliedProductGrams: Number(applyGrams.toFixed(6)),
                    consumedRefGrams: Number(refGramsConsumed.toFixed(6)),
                    portionValue: Number(memoPortionValue.toFixed(2))
                });
            }

            remainingProductGrams = Decimal.max(0, totalItemGoldWeight.minus(appliedProductGrams));
            remainingPortionValue = remainingProductGrams.times(currentPurityRate);
            metalValue = lockedPortionValue.plus(remainingPortionValue);

            const fullValueAtTodayRate = totalItemGoldWeight.times(currentPurityRate);
            itemSavings = Decimal.max(0, fullValueAtTodayRate.minus(metalValue));
            totalCustomerSavings = totalCustomerSavings.plus(itemSavings);
            totalLockedGoldValue = totalLockedGoldValue.plus(lockedPortionValue);

            rateUsed = totalItemGoldWeight.gt(0) 
                ? Number(metalValue.dividedBy(totalItemGoldWeight).toFixed(2)) 
                : currentPurityRate.toNumber();
        } else if (isGoldMetal && totalItemGoldWeight.gt(0)) {
            metalValue = totalItemGoldWeight.times(currentPurityRate);
            remainingPortionValue = metalValue;
            rateUsed = currentPurityRate.toNumber();
        } else {
            // Diamond-only or non-gold: metal value is 0!
            metalValue = new Decimal(0);
            remainingPortionValue = new Decimal(0);
            rateUsed = 0;
        }

        // Apply Gold Scheme: Hold Gold @ Avg Scheme Rate + Rest Gold @ Today's Rate
        // (GST is charged on complete Metal + Stone + Making; ONLY Making Charge Discount is deducted AFTER GST)
        let schemeGoldDeductedGrams = new Decimal(0);
        let schemeHoldGoldValue = new Decimal(0);
        let schemeItemBreakdown = [];

        if (isGoldMetal && !hasDiamonds && activeSchemes.some(s => s.schemeType === 'GOLD' && s.availableGrams.gt(0)) && remainingProductGrams.gt(0)) {
            let itemWeightNeeded = new Decimal(remainingProductGrams);

            for (const sch of activeSchemes.filter(s => s.schemeType === 'GOLD')) {
                if (sch.availableGrams.lte(0) || itemWeightNeeded.lte(0)) continue;

                const coverableProductGrams = sch.availableGrams.times(sch.refKarat).dividedBy(prodKarat);
                const applyGrams = Decimal.min(coverableProductGrams, itemWeightNeeded);
                if (applyGrams.lte(0)) continue;

                const refGramsConsumed = applyGrams.times(prodKarat).dividedBy(sch.refKarat);
                sch.availableGrams = Decimal.max(0, sch.availableGrams.minus(refGramsConsumed));
                sch.consumedGrams = sch.consumedGrams.plus(refGramsConsumed);

                schemeGoldDeductedGrams = schemeGoldDeductedGrams.plus(applyGrams);
                itemWeightNeeded = Decimal.max(0, itemWeightNeeded.minus(applyGrams));

                const schAvgRate = (sch.weightedAverageRate && sch.weightedAverageRate.gt(0))
                    ? sch.weightedAverageRate
                    : currentPurityRate;
                const holdGoldVal = applyGrams.times(schAvgRate);
                schemeHoldGoldValue = schemeHoldGoldValue.plus(holdGoldVal);
                sch.consumedValue = sch.consumedValue.plus(holdGoldVal);

                schemeItemBreakdown.push({
                    schemeId: sch.schemeId,
                    schemeType: 'GOLD',
                    purity: sch.purity,
                    appliedProductGrams: Number(applyGrams.toFixed(6)),
                    consumedRefGrams: Number(refGramsConsumed.toFixed(6)),
                    averageRateApplied: Number(schAvgRate.toFixed(2)),
                    holdGoldValue: Number(holdGoldVal.toFixed(2)),
                    savedGoldValue: Number(holdGoldVal.toFixed(2)),
                    makingDiscountPercent: sch.makingDiscountPercent
                });
            }

            remainingProductGrams = itemWeightNeeded; // Rest Gold
            remainingPortionValue = remainingProductGrams.times(currentPurityRate); // Rest Gold @ Today Rate
            metalValue = lockedPortionValue.plus(schemeHoldGoldValue).plus(remainingPortionValue);

            const savedGoldSavings = Decimal.max(0, schemeGoldDeductedGrams.times(currentPurityRate).minus(schemeHoldGoldValue));
            itemSavings = Decimal.max(0, itemSavings.plus(savedGoldSavings));
            totalCustomerSavings = totalCustomerSavings.plus(savedGoldSavings);

            // Gold Scheme ONLY: displayed Metal Rate = Total Metal Value / Total Metal Weight
            rateUsed = totalItemGoldWeight.gt(0)
                ? Number(metalValue.dividedBy(totalItemGoldWeight).toFixed(2))
                : currentPurityRate.toNumber();
        }

        // 6. Calculate Making Charges & Apply Discount
        // STRICT USER RULE: Making charge is calculated on GROSS WEIGHT ONLY when a scheme is applied!
        const isSchemeActive = activeSchemes.length > 0 || schemeItemBreakdown.length > 0;
        const weightForMaking = isSchemeActive ? (grossWeight > 0 ? grossWeight : netWeight) : netWeight;
        const weightForMakingBasis = isSchemeActive ? 'gross' : 'net';

        let makingValue = new Decimal(0);
        let makingCharges = productData.makingCharges ? Number(productData.makingCharges) : (productData.makingCharge ? Number(productData.makingCharge) : 0);
        const makingPercentage = productData.makingPercentage ? Number(productData.makingPercentage) : 0;

        if (makingPercentage > 0 && rateUsed > 0) {
            const makingBaseRate = schemeItemBreakdown.length > 0 ? currentPurityRate.toNumber() : rateUsed;
            const makingBaseValue = schemeItemBreakdown.length > 0 ? currentPurityRate.times(weightForMaking) : metalValue;
            if (productData.makingChargeType === 'per_gram') {
                makingCharges = roundTo2((makingPercentage / 100) * makingBaseRate);
                makingValue = toDecimal(makingCharges).times(weightForMaking);
            } else {
                makingValue = makingBaseValue.times(makingPercentage).dividedBy(100);
                makingCharges = roundTo2(makingValue.toNumber());
            }
        } else if (productData.makingChargeType === 'per_gram') {
            makingValue = toDecimal(makingCharges).times(weightForMaking);
        } else {
            makingValue = toDecimal(makingCharges);
        }

        let schemeMakingDiscountPercent = 0;
        let schemeMakingDiscountAmount = new Decimal(0);
        if (schemeItemBreakdown.length > 0 && weightForMaking > 0) {
            // Gold Scheme rule: compute making discount PER SCHEME on its own eligible hold gold weight fraction
            for (const sb of schemeItemBreakdown) {
                const sbPct = Number(sb.makingDiscountPercent || 0);
                if (sbPct <= 0) continue;
                const sbGrams = toDecimal(sb.appliedProductGrams || 0);
                const sbFraction = Decimal.min(1, sbGrams.dividedBy(weightForMaking));
                schemeMakingDiscountAmount = schemeMakingDiscountAmount.plus(
                    makingValue.times(sbFraction).times(sbPct).dividedBy(100)
                );
            }
            schemeMakingDiscountAmount = Decimal.min(makingValue, schemeMakingDiscountAmount);
            schemeMakingDiscountPercent = schemeItemBreakdown.length === 1
                ? (schemeItemBreakdown[0].makingDiscountPercent || 0)
                : (makingValue.gt(0) ? Number(schemeMakingDiscountAmount.dividedBy(makingValue).times(100).toFixed(2)) : 0);
        } else if (hasDiamonds && activeSchemes.some(s => s.schemeType === 'DIAMOND' && s.diamondMakingDiscountPercent > 0)) {
            schemeMakingDiscountPercent = activeSchemes.find(s => s.schemeType === 'DIAMOND')?.diamondMakingDiscountPercent || 0;
            if (schemeMakingDiscountPercent > 0) {
                schemeMakingDiscountAmount = makingValue.times(schemeMakingDiscountPercent).dividedBy(100);
            }
        }

        const manualDiscount = toDecimal(item.discount || 0);
        const totalDiscountAmount = manualDiscount.plus(schemeMakingDiscountAmount);
        let discountedMakingValue = makingValue;
        if (totalDiscountAmount.gt(0)) {
            discountedMakingValue = Decimal.max(0, makingValue.minus(totalDiscountAmount));
        }

        // 7-9. Subtotal, GST & Totals
        const isGoldSchemeItem = schemeItemBreakdown.length > 0;
        const gstRate = toDecimal(productData.gstRate || 3);
        const subtotal = isGoldSchemeItem
            ? metalValue.plus(makingValue).plus(stoneValue)
            : metalValue.plus(discountedMakingValue).plus(stoneValue);
        const gst = subtotal.times(gstRate).dividedBy(100);
        // For Gold Scheme ONLY: GST applies on complete price, then deduct Hold Gold Making Discount AND Hold Gold Value (already paid)
        const finalTotal = isGoldSchemeItem
            ? Decimal.max(0, subtotal.plus(gst).minus(totalDiscountAmount).minus(schemeHoldGoldValue))
            : subtotal.plus(gst);

        const itemGross = metalValue.plus(makingValue).plus(stoneValue).times(qty);
        cartGrossSubtotal = cartGrossSubtotal.plus(itemGross);
        cartSubtotal = cartSubtotal.plus(subtotal);
        cartGst = cartGst.plus(gst);
        cartTotal = cartTotal.plus(finalTotal);

        calculatedItems.push({
            originalIndex: pItem.originalIndex,
            ...productData,
            calculatedPrice: {
                metalValue: Number(metalValue.toFixed(2)),
                makingCharge: Number(makingValue.toFixed(2)),
                originalMakingCharge: Number(makingValue.toFixed(2)),
                unitMakingCharge: makingCharges,
                weightForMakingBasis,
                weightForMaking: roundTo3(weightForMaking),
                eligibleGoldWeight: Number(eligibleGoldWeight.toFixed(3)),
                discountedMakingValue: Number(discountedMakingValue.toFixed(2)),
                stoneValue,
                diamondValue: pItem.diamondValue,
                otherStoneValue: pItem.otherStoneValue,
                discountAmount: Number(totalDiscountAmount.toFixed(2)),
                subtotal: Number(subtotal.toFixed(2)),
                gst: Number(gst.toFixed(2)),
                finalTotal: Number(finalTotal.toFixed(2)),
                rateUsed,
                currentPurityRate: Number(currentPurityRate.toFixed(2)),
                rateLock: {
                    referencePurity: itemConsumedBreakdown[0]?.referencePurity || activeMemos[0]?.referencePurity || '22K',
                    productPurity: productPurity,
                    appliedProductGrams: Number(appliedProductGrams.toFixed(6)),
                    remainingProductGrams: Number(remainingProductGrams.toFixed(6)),
                    consumedRefGrams: roundTo4(itemConsumedBreakdown.reduce((s, b) => s + b.consumedRefGrams, 0)),
                    lockedPortionValue: Number(lockedPortionValue.toFixed(2)),
                    remainingPortionValue: Number(remainingPortionValue.toFixed(2)),
                    savings: Number(itemSavings.toFixed(2)),
                    lockedRate: itemConsumedBreakdown[0]?.lockedRate || activeMemos[0]?.lockedRate.toNumber() || 0,
                    effectiveLockedRate: itemConsumedBreakdown[0]?.effectiveKaratRate || (itemConsumedBreakdown[0]?.lockedRate ? Number((itemConsumedBreakdown[0].lockedRate * (prodKarat.toNumber() / parseKarat(itemConsumedBreakdown[0].referencePurity))).toFixed(2)) : 0),
                    breakdown: itemConsumedBreakdown
                },
                schemeLock: schemeItemBreakdown.length > 0 ? {
                    schemeId: schemeItemBreakdown[0].schemeId,
                    schemeType: 'GOLD',
                    purity: schemeItemBreakdown[0].purity,
                    initialGoldWeight: Number(totalItemGoldWeight.toFixed(6)),
                    savedGoldDeducted: Number(schemeGoldDeductedGrams.toFixed(6)),
                    restGoldWeight: Number(remainingProductGrams.toFixed(6)),
                    todayRate: Number(currentPurityRate.toFixed(2)),
                    holdGoldValue: Number(schemeHoldGoldValue.toFixed(2)),
                    restGoldValue: Number(remainingPortionValue.toFixed(2)),
                    makingDiscountPercent: schemeMakingDiscountPercent,
                    savings: Number(schemeGoldDeductedGrams.times(currentPurityRate).toFixed(2))
                } : null
            },
            quantity: qty
        });
    }

    calculatedItems.sort((a, b) => a.originalIndex - b.originalIndex);
    calculatedItems.forEach(i => { delete i.originalIndex; });

    const cartFinalTotal = cartTotal;
    let remainingPayableForReturnMemos = new Decimal(cartFinalTotal);

    const hasAnyDiamond = calculatedItems.some(ci => (ci.stoneDetails || []).some(s => String(s.stoneType || '').toLowerCase() === 'diamond') || Number(ci.calculatedPrice?.stoneValue || 0) > 0);
    const hasAnyGold = calculatedItems.some(ci => String(ci.metalDetails?.metalType || '').toLowerCase() === 'gold');
    const hasAnyPureGold = calculatedItems.some(ci => {
        const isDia = (ci.stoneDetails || []).some(s => String(s.stoneType || '').toLowerCase() === 'diamond') || Number(ci.calculatedPrice?.stoneValue || 0) > 0;
        return String(ci.metalDetails?.metalType || '').toLowerCase() === 'gold' && !isDia;
    });
    const schemeWarnings = [];
    if (activeSchemes.some(s => s.schemeType === 'GOLD') && hasAnyDiamond) {
        schemeWarnings.push('Gold Scheme cannot be applied on Diamond products. Please select a Gold product or use a Diamond Scheme.');
    }
    if (activeSchemes.some(s => s.schemeType === 'DIAMOND') && hasAnyPureGold) {
        schemeWarnings.push('Diamond Scheme cannot be applied on Gold products. Please select a Diamond product or use a Gold Scheme.');
    }

    let totalAdvanceDeduction = new Decimal(0);
    for (const m of activeMemos) {
        let cashDeducted = new Decimal(0);
        if (m.memoCategory === 'SALES_RETURN') {
            // Preserve both rate-locked gold value AND remaining saved diamond/making/tax INR value
            const memoEligibleForCart = (!hasAnyDiamond || m.redeemableOnDiamond) && (!hasAnyGold || m.redeemableOnGold);
            const goldPortion = Decimal.min(
                m.balance,
                (m.goldCreditBalance && m.goldCreditBalance.gt(0))
                    ? Decimal.min(m.consumedValue, m.goldCreditBalance)
                    : m.consumedValue
            );
            const afterGoldPayable = Decimal.max(0, remainingPayableForReturnMemos.minus(goldPortion));
            const nonGoldAvail = Decimal.max(0, m.balance.minus(goldPortion));
            const nonGoldApplied = m.consumedGrams.gt(0)
                ? Decimal.min(m.nonGoldCreditBalance.gt(0) ? m.nonGoldCreditBalance : nonGoldAvail, afterGoldPayable)
                : (memoEligibleForCart ? Decimal.min(m.balance, afterGoldPayable) : new Decimal(0));
            cashDeducted = Decimal.min(m.balance, Decimal.min(remainingPayableForReturnMemos, goldPortion.plus(nonGoldApplied)));
            m.goldCreditUsed = Decimal.min(goldPortion, cashDeducted);
            m.nonGoldCreditUsed = Decimal.max(0, cashDeducted.minus(m.goldCreditUsed));
            remainingPayableForReturnMemos = Decimal.max(0, remainingPayableForReturnMemos.minus(cashDeducted));
        } else {
            let goldPortion = new Decimal(0);
            if (m.initialGrams && m.initialGrams.gt(0)) {
                const fractionConsumed = Decimal.min(1, m.consumedGrams.dividedBy(m.initialGrams));
                goldPortion = Decimal.min(m.balance, fractionConsumed.times(m.balance));
            } else {
                goldPortion = Decimal.min(m.balance, m.consumedValue);
            }
            // Deduct full available cash balance (up to remaining bill total), applying leftover advance after gold lock to making/GST
            cashDeducted = Decimal.min(m.balance, remainingPayableForReturnMemos);
            m.goldCreditUsed = Decimal.min(goldPortion, cashDeducted);
            m.nonGoldCreditUsed = Decimal.max(0, cashDeducted.minus(m.goldCreditUsed));
            remainingPayableForReturnMemos = Decimal.max(0, remainingPayableForReturnMemos.minus(cashDeducted));
        }
        m.cashAdvanceDeducted = cashDeducted;
        totalAdvanceDeduction = totalAdvanceDeduction.plus(cashDeducted);
    }

    for (const sm of salesReturnMonetaryMemos) {
        const eligible = (!hasAnyDiamond || sm.redeemableOnDiamond) && (!hasAnyGold || sm.redeemableOnGold);
        const applied = eligible ? Decimal.min(sm.balance, remainingPayableForReturnMemos) : new Decimal(0);
        sm.cashAdvanceDeducted = applied;
        sm.goldCreditUsed = new Decimal(0);
        sm.nonGoldCreditUsed = applied;
        remainingPayableForReturnMemos = Decimal.max(0, remainingPayableForReturnMemos.minus(applied));
        totalAdvanceDeduction = totalAdvanceDeduction.plus(applied);
    }

    const allResolvedMemos = [...activeMemos, ...salesReturnMonetaryMemos];

    return {
        items: calculatedItems,
        summary: {
            grossSubtotal: roundTo2(cartGrossSubtotal.toNumber()),
            subtotal: roundTo2(cartSubtotal.toNumber()),
            gst: roundTo2(cartGst.toNumber()),
            total: roundTo2(cartSubtotal.plus(cartGst).toNumber()),
            schemeWarnings,
            goldLock: allResolvedMemos.length > 0 && allResolvedMemos.some(m => m.consumedGrams.gt(0) || m.initialGrams.gt(0) || (m.cashAdvanceDeducted && m.cashAdvanceDeducted.gt(0))) ? {
                memoId: allResolvedMemos.map(m => m.memoId).join(', '),
                referencePurity: allResolvedMemos[0]?.referencePurity || '22K',
                lockedRate: allResolvedMemos[0]?.lockedRate.toNumber() || 0,
                initialAvailableGrams: roundTo4(allResolvedMemos.reduce((s, m) => s.plus(m.initialGrams), new Decimal(0)).toNumber()),
                consumedRefGrams: roundTo4(allResolvedMemos.reduce((s, m) => s.plus(m.consumedGrams), new Decimal(0)).toNumber()),
                remainingRefGrams: roundTo4(allResolvedMemos.reduce((s, m) => s.plus(m.availableGrams), new Decimal(0)).toNumber()),
                totalLockedGoldValue: roundTo2(totalLockedGoldValue.toNumber()),
                totalCustomerSavings: roundTo2(totalCustomerSavings.toNumber()),
                totalAdvanceDeduction: roundTo2(totalAdvanceDeduction.toNumber()),
                memos: allResolvedMemos.map(m => ({
                    memoId: m.memoId,
                    memoCategory: m.memoCategory || 'ADVANCE',
                    referencePurity: m.referencePurity,
                    lockedRate: Number(m.lockedRate.toFixed(2)),
                    initialAvailableGrams: Number(m.initialGrams.toFixed(4)),
                    consumedRefGrams: Number(m.consumedGrams.toFixed(4)),
                    remainingRefGrams: Number(m.availableGrams.toFixed(4)),
                    consumedValue: Number((m.cashAdvanceDeducted || m.consumedValue).toFixed(2)),
                    goldCreditUsed: Number((m.goldCreditUsed || 0).toFixed(2)),
                    nonGoldCreditUsed: Number((m.nonGoldCreditUsed || 0).toFixed(2)),
                    lockedGoldDeliveredValue: Number(m.consumedValue.toFixed(2)),
                    remainingBalance: Number(Decimal.max(0, m.balance.minus(m.cashAdvanceDeducted || m.consumedValue)).toFixed(2))
                }))
            } : null,
            scheme: activeSchemes.length > 0 && activeSchemes.some(s => s.consumedGrams.gt(0) || s.consumedValue.gt(0)) ? {
                schemes: activeSchemes.map(s => ({
                    schemeId: s.schemeId,
                    schemeType: s.schemeType,
                    purity: s.purity,
                    initialGrams: Number(s.initialGrams.toFixed(4)),
                    consumedRefGrams: Number(s.consumedGrams.toFixed(4)),
                    remainingRefGrams: Number(s.availableGrams.toFixed(4)),
                    consumedValue: Number(s.consumedValue.toFixed(2)),
                    makingDiscountPercent: s.makingDiscountPercent,
                    diamondDiscountPercent: s.diamondDiscountPercent
                })),
                consumedRefGrams: roundTo4(activeSchemes.reduce((s, sch) => s.plus(sch.consumedGrams), new Decimal(0)).toNumber()),
                remainingRefGrams: roundTo4(activeSchemes.reduce((s, sch) => s.plus(sch.availableGrams), new Decimal(0)).toNumber()),
                totalCustomerSavings: roundTo2(activeSchemes.reduce((s, sch) => s.plus(sch.consumedValue), new Decimal(0)).toNumber())
            } : null
        }
    };
};


/**
 * Create a new POS sale with ERP Financial Integration
 */
const createOrder = async (orderData) => {
    // We use Prisma interactive transactions
    return await prisma.$transaction(async (tx) => {
        // Resolve store UUID from shop_id
        const store = await tx.store.findUnique({ where: { shop_id: orderData.shop_id } });
        if (!store) throw new Error(`Store not found for shop_id: ${orderData.shop_id}`);
        const storeId = store.id;

        // 1. Generate Order Number (Format: CS-INV-001)
        const orderNumber = await generateInvoiceNumber(tx);

        // Validate PAN for large transactions
        if (orderData.grandTotal > 200000 && !orderData.customerPan) {
            throw new Error('PAN is mandatory for transactions above ₹2,00,000');
        }
        if (orderData.customerPan && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(orderData.customerPan)) {
            throw new Error('Invalid PAN card format. It should be like ABCDE1234F');
        }

        // Prepare totals
        let totalCash = 0;
        let totalCard = 0;
        let totalAmex = 0;
        let totalUpi = 0;
        let totalBank = 0;
        let totalOnline = 0;
        let totalCredit = 0;
        let totalSchemeRedemption = 0;
        let totalCreditMemo = 0;

        for (const payment of orderData.payments || []) {
            const amt = Number(payment.amount) || 0;
            if (payment.method === 'cash') {
                totalCash += amt;
            } else if (payment.method === 'amex') {
                totalAmex += amt;
                totalOnline += amt;
            } else if (payment.method === 'card') {
                totalCard += amt;
                totalOnline += amt;
            } else if (payment.method === 'upi') {
                totalUpi += amt;
                totalOnline += amt;
            } else if (['neft', 'rtgs', 'neft_rtgs', 'bank_transfer'].includes(payment.method)) {
                totalBank += amt;
                totalOnline += amt;
                const specificMethod = payment.method === 'rtgs' ? 'rtgs' : 'neft';
                const rawUtr = payment.utrNumber || payment.referenceId || payment.transactionId;
                const cleanUtr = await validateAndCheckDuplicateUtr(tx, rawUtr, payment.method.toUpperCase());
                // Attach clean UTR back to payment object for downstream use
                payment.utrNumber = cleanUtr;
                payment.referenceId = cleanUtr;
                // Append UTR tag to order notes so duplicate detection and printable invoices can parse it
                orderData.notes = (orderData.notes ? orderData.notes + '||' : '') + `PAYMENT_REF:${specificMethod}:UTR:${cleanUtr}:${amt}`;
            } else if (payment.method === 'credit') {
                totalCredit += amt;
            } else if (payment.method === 'scheme_redemption') {
                totalSchemeRedemption += amt;
            } else if (payment.method === 'credit_memo') {
                totalCreditMemo += amt;
            }
        }

        // Preserve manual round-off deduction in order notes for invoice reprint/download
        if (orderData.roundOff && Number(orderData.roundOff) !== 0) {
            orderData.notes = (orderData.notes ? orderData.notes + '||' : '') + `ROUND_OFF:${orderData.roundOff}`;
        }

        // 2. Handle Scheme Redemption (with SECURITY VALIDATION & 27 RULES)
        const redeemedSchemeIds = [];
        const schemePayments = (orderData.payments || []).filter(p => p.method === 'scheme_redemption');
        const hasSchemesToRedeem = schemePayments.length > 0 || totalSchemeRedemption > 0 || (orderData.redeemedSchemeIds && orderData.redeemedSchemeIds.length > 0) || orderData.redeemedSchemeId;

        if (hasSchemesToRedeem) {
            const totalOrderAmount = Number(orderData.grandTotal || 0);
            if (!orderData.customerId) throw new ApiError(400, 'Customer ID is required to redeem a scheme');

            // Find all scheme redemption payment entries or redeemed scheme IDs
            let schemeTasks = schemePayments;
            if (schemeTasks.length === 0) {
                const rawIds = orderData.redeemedSchemeIds || (orderData.redeemedSchemeId ? [orderData.redeemedSchemeId] : []);
                schemeTasks = (Array.isArray(rawIds) ? rawIds : [rawIds]).map(id => ({ schemeId: id, amount: 0 }));
            }

            if (schemeTasks.length === 0) {
                throw new ApiError(400, 'Scheme ID is required for scheme redemption');
            }

            // Calculate total cart weights and charges for scheme eligibility
            let totalNetGoldWeightRequired = 0;
            let eligibleMakingCharges = 0;
            let eligibleDiamondPrice = 0;
            let eligibleDiamondMaking = 0;

            for (const item of orderData.items || []) {
                const prodId = item.productId || item.product;
                const product = await tx.product.findUnique({ where: { id: prodId } });
                if (product) {
                    const category = (product.category || '').toLowerCase();
                    const title = (product.title || product.name || '').toLowerCase();

                    // Rule 7: Bullion restriction
                    if (category.includes('coin') || category.includes('bar') || title.includes('coin') || title.includes('gold bar')) {
                        throw new Error(`Bullion Restriction: Scheme is not applicable to coins or bars (${product.title || product.name}). Applicable to jewellery.`);
                    }

                    const itemNetWeight = Number(item.netWeight || product.netWeight || product.weight || 0) * (item.quantity || 1);
                    const itemGrossWeight = Number(item.grossWeight || product.metalDetails?.grossWeight || product.grossWeight || product.weight || itemNetWeight) * (item.quantity || 1);
                    totalNetGoldWeightRequired += itemNetWeight;

                    let itemMaking = Number(item.makingCharge || 0) * (item.quantity || 1);
                    if (!itemMaking) {
                        const unitMaking = Number(product.makingCharges || 0);
                        if (product.makingChargeType === 'per_gram') {
                            const w = hasSchemesToRedeem ? (itemGrossWeight > 0 ? itemGrossWeight : itemNetWeight) : itemNetWeight;
                            itemMaking = unitMaking * w;
                        } else {
                            itemMaking = unitMaking * (item.quantity || 1);
                        }
                    }
                    eligibleMakingCharges += itemMaking;

                    const itemDiamondVal = Number(item.stoneCharges || product.stoneCharges || 0) * (item.quantity || 1);
                    eligibleDiamondPrice += itemDiamondVal;
                    eligibleDiamondMaking += itemMaking;
                }
            }

            let remainingGoldWeightToCover = totalNetGoldWeightRequired;

            for (const sp of schemeTasks) {
                const targetSchemeId = sp.schemeId || sp.referenceId || orderData.redeemedSchemeId;
                if (!targetSchemeId) throw new ApiError(400, 'Scheme ID is required for each scheme redemption');

                const scheme = await tx.scheme.findUnique({
                    where: { id: targetSchemeId },
                    include: { customer: true, installments: true }
                });
                if (!scheme) throw new Error(`Scheme #${targetSchemeId} not found`);

                // Rule 10: Only the person in whose name the scheme is registered can redeem it
                if (scheme.customerId !== orderData.customerId) {
                    throw new Error('SECURITY ALERT: Unauthorized scheme redemption attempt. Scheme does not belong to this customer (Rule 10).');
                }

                if (scheme.status === 'closed') throw new Error(`Scheme #${scheme.schemeId || scheme.id} is already closed`);
                if (scheme.status === 'redeemed' && Number(scheme.accumulatedGrams || 0) <= Number(scheme.redeemedGrams || 0)) {
                    throw new Error(`Scheme #${scheme.schemeId || scheme.id} has already been fully redeemed`);
                }

                // Rule 5, 13 & 22: Tiered Benefit Ratio (4 Tiers)
                const monthlyInst = Number(scheme.monthlyInstallment || 1);
                const totalPaid = Number(scheme.totalPaid || 0);
                const totalMonths = Number(scheme.totalMonths || 11);
                const paidInstallmentCount = Math.min(totalMonths, Math.floor(totalPaid / (monthlyInst > 0 ? monthlyInst : 1)));

                const enrollmentDate = new Date(scheme.startDate || scheme.createdAt);
                const daysSinceEnrollment = Math.floor((new Date() - enrollmentDate) / (1000 * 60 * 60 * 24));

                let benefitRatio = 0;
                let benefitTier = 'NO_BENEFIT';
                const isFullTenure = scheme.status === 'matured' || scheme.status === 'completed' || (paidInstallmentCount >= totalMonths) || (daysSinceEnrollment >= 330 && daysSinceEnrollment <= 365);
                const isHalfTenure = !isFullTenure && ((paidInstallmentCount >= Math.ceil(totalMonths / 2)) || (daysSinceEnrollment >= 180 && daysSinceEnrollment < 330));

                if (isFullTenure) {
                    benefitRatio = 1.0;
                    benefitTier = 'FULL_TENURE_100_PERCENT_BENEFIT';
                } else if (!isFullTenure && daysSinceEnrollment >= 365) {
                    benefitRatio = 0;
                    benefitTier = 'EXPIRED_365_DAYS_ZERO_BENEFIT';
                } else if (isHalfTenure) {
                    benefitRatio = 0.5;
                    benefitTier = 'TENURE_6_TO_11_MONTHS_PARTIAL_BENEFIT';
                } else {
                    benefitRatio = 0;
                    benefitTier = 'TENURE_UNDER_6_MONTHS_ZERO_BENEFIT';
                }

                // Rule 9: PAN card mandatory for purchases exceeding ₹2,00,000
                const customerPan = scheme.customer?.panNumber || orderData.customerPan;
                if (totalOrderAmount > 200000 && !customerPan) {
                    throw new Error('Rule 9 Mandatory Requirement: PAN card is required for jewellery purchases exceeding ₹2,00,000.');
                }

                // Rule 18 & 19: No additional promotional coupons or vouchers can be combined with scheme benefit
                if (orderData.couponCode || orderData.voucherCode) {
                    throw new Error('Rule 18 & 19 Restriction: Additional promotional coupons or vouchers cannot be combined with scheme benefit redemption.');
                }
                if (orderData.discount && Number(orderData.discount) > 0 && !orderData.isSchemeDiscount) {
                    throw new Error('Rule 18 & 19 Restriction: Additional manual discounts cannot be combined with scheme benefit redemption.');
                }

                // Rule 26 & Management Authorization: Dual OTP Verification
                const schemeOtp = sp.otp || orderData.schemeOtp;
                const managementOtp = sp.managementOtp || orderData.managementOtp;
                const MANAGEMENT_PHONE = process.env.MANAGEMENT_SCHEME_OTP_PHONE || '7887973088';

                const { cacheHelper } = require('../../config');
                let customerPreVerified = false;
                let mgmtPreVerified = false;
                if (cacheHelper) {
                    customerPreVerified = await cacheHelper.get(`scheme_customer_verified_${scheme.id}`);
                    mgmtPreVerified = await cacheHelper.get(`scheme_mgmt_verified_${scheme.id}`);
                }

                // Step 1: Mandatory Customer OTP Verification
                if (!schemeOtp && !customerPreVerified && !orderData.overrideSchemeOtp) {
                    throw new Error(`Rule 26 Mandatory Requirement: Customer OTP verification is required to authorize redemption of scheme #${scheme.schemeId || scheme.id}.`);
                }
                if (schemeOtp && !orderData.overrideSchemeOtp) {
                    const otpService = require('../../utils/otpService');
                    await otpService.verifyOTP(scheme.customer.phone, schemeOtp, false);
                }

                // Step 2: Mandatory Management OTP Verification
                if (!managementOtp && !mgmtPreVerified && !orderData.overrideSchemeOtp) {
                    throw new Error(`Management Security Alert: Management OTP verification (sent to ${MANAGEMENT_PHONE}) is mandatory for scheme #${scheme.schemeId || scheme.id}. Sales executive cannot redeem without management approval.`);
                }
                if (managementOtp && !orderData.overrideSchemeOtp) {
                    const otpService = require('../../utils/otpService');
                    let isMgmtValid = false;
                    try {
                        await otpService.verifyOTP(`scheme_mgmt_otp_${scheme.id}`, String(managementOtp).trim(), false);
                        isMgmtValid = true;
                    } catch (e) {
                        try {
                            await otpService.verifyOTP(MANAGEMENT_PHONE, String(managementOtp).trim(), false);
                            isMgmtValid = true;
                        } catch (e2) {}
                    }
                    if (!isMgmtValid && !mgmtPreVerified) {
                        throw new Error(`Invalid or expired Management OTP for ${MANAGEMENT_PHONE} on scheme #${scheme.schemeId || scheme.id}.`);
                    }
                }

                // Clear scheme verification flags after successful billing usage
                if (cacheHelper) {
                    await cacheHelper.del(`scheme_customer_verified_${scheme.id}`).catch(() => {});
                    await cacheHelper.del(`scheme_mgmt_verified_${scheme.id}`).catch(() => {});
                }

                let metaDiscounts = {};
                try {
                    if (scheme.notes && scheme.notes.trim().startsWith('{')) {
                        metaDiscounts = JSON.parse(scheme.notes);
                    }
                } catch (e) { }

                const thisSchemeAppliedAmount = Number(sp.amount || 0);
                let newRedeemedGrams = Number(scheme.redeemedGrams || 0);
                let leftoverGrams = 0;
                let gramsDebited = 0;
                let missingGrams = 0;
                let newStatus = 'redeemed';
                let schemeRedemptionAudit = null;
                let schemeGoldRateUsed = null;

                if (scheme.schemeType === 'GOLD') {
                    const totalAccumulated = Number(scheme.accumulatedGrams || 0);
                    const currentRedeemed = Number(scheme.redeemedGrams || 0);
                    const availableGrams = Number(Math.max(0, totalAccumulated - currentRedeemed).toFixed(4));

                    if (availableGrams <= 0) {
                        throw new Error(`Scheme #${scheme.schemeId || scheme.id} has zero remaining gold grams available for redemption.`);
                    }

                    const weightToDebitAgainst = remainingGoldWeightToCover > 0 ? remainingGoldWeightToCover : availableGrams;
                    gramsDebited = Number(Math.min(availableGrams, weightToDebitAgainst).toFixed(4));
                    leftoverGrams = Number(Math.max(0, availableGrams - gramsDebited).toFixed(4));
                    missingGrams = Number(Math.max(0, weightToDebitAgainst - availableGrams).toFixed(4));
                    newRedeemedGrams = Number((currentRedeemed + gramsDebited).toFixed(4));
                    newStatus = leftoverGrams > 0.0001 ? 'partially_redeemed' : 'redeemed';
                    remainingGoldWeightToCover = Math.max(0, remainingGoldWeightToCover - gramsDebited);

                    const p = String(scheme.purity || '22K').trim().toUpperCase();
                    const aliases = (p === '22K' || p === '916' || p === '22KT') ? ['22K', '916', '22KT'] :
                                    (p === '18K' || p === '750' || p === '18KT') ? ['18K', '750', '18KT'] :
                                    (p === '14K' || p === '585' || p === '14KT') ? ['14K', '585', '14KT'] :
                                    (p === '24K' || p === '999' || p === '24KT') ? ['24K', '999', '24KT'] : [p];

                    const schemeRateRecord = await tx.schemeGoldRate.findFirst({
                        where: {
                            metal: { equals: 'gold', mode: 'insensitive' },
                            purity: { in: aliases, mode: 'insensitive' }
                        },
                        orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }]
                    });
                    if (schemeRateRecord) {
                        schemeGoldRateUsed = Number(Number(schemeRateRecord.ratePerGram).toFixed(2));
                    }

                    const configuredGoldFull = Number(metaDiscounts.goldMakingDiscountFull || metaDiscounts.goldMakingDiscountUpToFull || 100);
                    const configuredGoldHalf = Number(metaDiscounts.goldMakingDiscountUpToHalf || 50);
                    const makingDiscountPercent = benefitRatio === 1.0 ? configuredGoldFull : (benefitRatio === 0.5 ? configuredGoldHalf : 0);
                    const makingDiscountAmount = roundTo2(eligibleMakingCharges * (makingDiscountPercent / 100));

                    schemeRedemptionAudit = {
                        schemeType: 'GOLD',
                        purity: scheme.purity,
                        availableGramsBefore: availableGrams,
                        gramsDebited,
                        leftoverGrams,
                        missingGrams,
                        totalNetGoldWeightRequired: Number(totalNetGoldWeightRequired.toFixed(4)),
                        schemeGoldRateUsed,
                        missingGoldPricedAtSchemeRate: (missingGrams > 0 && schemeGoldRateUsed) ? roundTo2(missingGrams * schemeGoldRateUsed) : 0,
                        eligibleMakingCharges,
                        makingDiscountPercent,
                        makingDiscountAmount,
                        benefitTier,
                        benefitRatio
                    };
                } else if (scheme.schemeType === 'DIAMOND') {
                    const configuredDiaFull = Number(metaDiscounts.diamondFlatDiscountFull || 40);
                    const configuredDiaHalf = Number(metaDiscounts.diamondFlatDiscountHalf || 20);
                    const configuredDiaMakingFull = Number(metaDiscounts.diamondMakingDiscountFull || metaDiscounts.diamondMakingFlatDiscountFull || 40);
                    const configuredDiaMakingHalf = Number(metaDiscounts.diamondMakingDiscountHalf || metaDiscounts.diamondMakingFlatDiscountHalf || 20);

                    const diamondDiscountPercent = benefitRatio === 1.0 ? configuredDiaFull : (benefitRatio === 0.5 ? configuredDiaHalf : 0);
                    const makingDiscountPercent = benefitRatio === 1.0 ? configuredDiaMakingFull : (benefitRatio === 0.5 ? configuredDiaMakingHalf : 0);
                    const diamondDiscountAmount = roundTo2(eligibleDiamondPrice * (diamondDiscountPercent / 100));
                    const makingDiscountAmount = roundTo2(eligibleDiamondMaking * (makingDiscountPercent / 100));

                    schemeRedemptionAudit = {
                        schemeType: 'DIAMOND',
                        eligibleDiamondPrice,
                        diamondDiscountPercent,
                        diamondDiscountAmount,
                        eligibleDiamondMaking,
                        makingDiscountPercent,
                        makingDiscountAmount,
                        benefitTier,
                        benefitRatio
                    };
                }

                // Update scheme status and grams balance
                const recordedRedemptionAmount = thisSchemeAppliedAmount > 0 
                    ? thisSchemeAppliedAmount 
                    : (scheme.schemeType === 'GOLD' ? roundTo2(gramsDebited * (schemeGoldRateUsed || 0)) : Number(scheme.totalPaid || 0));

                await tx.scheme.update({
                    where: { id: scheme.id },
                    data: {
                        redeemedGrams: newRedeemedGrams,
                        status: newStatus,
                        redemptionDate: new Date(),
                        redemptionValue: (Number(scheme.redemptionValue || 0) + recordedRedemptionAmount)
                    }
                });

                // Activity Log for Scheme Redemption
                await tx.schemeActivityLog.create({
                    data: {
                        schemeId: scheme.id,
                        action: 'REDEMPTION',
                        description: `Scheme redeemed on order ${orderNumber}. Applied: ₹${recordedRedemptionAmount.toLocaleString('en-IN')}.${scheme.schemeType === 'GOLD' ? ` Debited: ${gramsDebited}g, Leftover: ${leftoverGrams}g.` : ''}`,
                        details: {
                            orderNumber,
                            totalOrderAmount,
                            thisSchemeAppliedAmount,
                            daysSinceEnrollment,
                            customerPhone: scheme.customer?.phone,
                            managementPhone: MANAGEMENT_PHONE,
                            managementAuthorized: true,
                            customerPan: customerPan ? `****${customerPan.slice(-4)}` : null,
                            ...schemeRedemptionAudit
                        },
                        performedById: orderData.billedBy
                    }
                });

                redeemedSchemeIds.push(scheme.id);
                // Append Scheme tag to order notes so printable invoice and reprints can parse it
                orderData.notes = (orderData.notes ? orderData.notes + '||' : '') + `PAYMENT_REF:scheme:${scheme.schemeId || scheme.id}:${thisSchemeAppliedAmount}:GRAMS:${gramsDebited}:TYPE:${scheme.schemeType}:DISC:${schemeRedemptionAudit?.makingDiscountPercent || 0}`;
            }
        }

        // 3. Handle Credit Memo Redemption (with row-level FOR UPDATE lock + relational tracking)
        const creditMemoRedemptionCreates = [];
        if (totalCreditMemo > 0) {
            const verifiedCustomerPhonesInBatch = new Set();
            for (const payment of orderData.payments) {
                if (payment.method === 'credit_memo') {
                    if (!payment.referenceId || !payment.referenceId.trim()) {
                        throw new ApiError(400, 'Reference ID (Credit Memo ID) is required for credit_memo payment. Please select a valid Credit Memo.');
                    }

                    const parsedAmount = Number(payment.amount);
                    if (parsedAmount <= 0) {
                        throw new ApiError(400, `Credit Memo #${payment.referenceId} payment amount must be positive.`);
                    }

                    // Row lock prevents two cashiers from redeeming the same CreditMemo concurrently
                    await tx.$queryRaw`SELECT id FROM "CreditMemo" WHERE "memoId" = ${payment.referenceId.trim()} FOR UPDATE`;

                    const memo = await tx.creditMemo.findFirst({
                        where: {
                            memoId: payment.referenceId.trim()
                        },
                        include: { customer: { select: { phone: true } } }
                    });

                    if (!memo) throw new ApiError(404, `Credit Memo #${payment.referenceId} not found.`);
                    if (!['active', 'partially_used'].includes(memo.status)) {
                        throw new ApiError(400, `Credit Memo #${memo.memoId} is ${memo.status} and cannot be redeemed.`);
                    }
                    if (memo.expiresAt && new Date(memo.expiresAt) < new Date()) {
                        throw new ApiError(400, `Credit Memo #${memo.memoId} has expired.`);
                    }
                    if (orderData.customerId && memo.customerId && memo.customerId !== orderData.customerId) {
                        throw new ApiError(403, `Security Alert: Credit Memo #${memo.memoId} belongs to a different customer.`);
                    }
                    if (Number(memo.balance) < parsedAmount) {
                        throw new ApiError(400, `Credit Memo #${payment.referenceId} has insufficient balance. (Available: ₹${memo.balance}, Required: ₹${parsedAmount})`);
                    }

                    // Security: Verify OTP or redemption authorization token
                    const authToken = payment.redemptionAuthToken || orderData.creditMemoAuthToken;
                    const otp = payment.otp || payment.redemptionOtp || orderData.creditMemoOtp;
                    let authValid = false;

                    if (authToken) {
                        const { cacheHelper } = require('../../config');
                        if (cacheHelper) {
                            const cachedAuth = await cacheHelper.get(`credit_memo_auth_${authToken}`);
                            if (cachedAuth && !cachedAuth.used && cachedAuth.memoIds?.includes(memo.memoId)) {
                                authValid = true;
                            }
                        }
                    }

                    if (!authValid && !payment.skipOtp && !orderData.skipCreditMemoOtp) {
                        if (!otp) {
                            throw new ApiError(400, `Security Requirement: Customer OTP verification is required to redeem Credit Memo #${memo.memoId}.`);
                        }
                        const cleanCustomerPhone = memo.customer?.phone ? String(memo.customer.phone).replace(/\D/g, '').slice(-10) : null;
                        let otpVerified = false;

                        // If this customer's OTP was already verified in this batch, approve seamlessly
                        if (cleanCustomerPhone && verifiedCustomerPhonesInBatch.has(cleanCustomerPhone)) {
                            otpVerified = true;
                        } else {
                            const otpService = require('../../utils/otpService');
                            const otpKey = `credit_memo_otp_${memo.memoId}`;
                            try {
                                await otpService.verifyOTP(otpKey, String(otp).trim(), false);
                                otpVerified = true;
                            } catch (e1) {
                                if (cleanCustomerPhone) {
                                    try {
                                        await otpService.verifyOTP(cleanCustomerPhone, String(otp).trim(), false);
                                        otpVerified = true;
                                    } catch (e2) { }
                                }
                            }
                        }

                        if (otpVerified && cleanCustomerPhone) {
                            verifiedCustomerPhonesInBatch.add(cleanCustomerPhone);
                        } else if (!otpVerified) {
                            throw new ApiError(400, `Invalid or expired OTP for Credit Memo #${memo.memoId}. Redemption denied for security.`);
                        }
                    }

                    const currentBal = toDecimal(memo.balance);
                    const parsedAmt = toDecimal(parsedAmount);
                    const newBalDecimal = Decimal.max(0, currentBal.minus(parsedAmt));
                    const newBalance = Number(newBalDecimal.toFixed(2));
                    let newRemainingGrams = memo.remainingGrams !== null ? toDecimal(memo.remainingGrams) : null;
                    let newRemainingPureGrams = memo.remainingPureGrams !== null ? toDecimal(memo.remainingPureGrams) : null;

                    let gramsConsumed = new Decimal(0);
                    let pureGramsConsumed = new Decimal(0);
                    const refPurity = memo.referencePurity || memo.exchangePurity || '22K';
                    const rate = toDecimal(memo.lockedGoldRate || 0);

                    if (newBalance <= 0) {
                        gramsConsumed = toDecimal(memo.remainingGrams || 0);
                        pureGramsConsumed = toDecimal(memo.remainingPureGrams || 0);
                        newRemainingGrams = new Decimal(0);
                        newRemainingPureGrams = new Decimal(0);
                    } else if (rate.gt(0)) {
                        // Check if exact consumed reference grams is supplied from backend calculated cart
                        if (payment.consumedRefGrams !== undefined && payment.consumedRefGrams !== null && Number(payment.consumedRefGrams) >= 0) {
                            gramsConsumed = toDecimal(payment.consumedRefGrams);
                        } else {
                            gramsConsumed = parsedAmt.dividedBy(rate);
                        }

                        if (newRemainingGrams !== null) {
                            gramsConsumed = Decimal.min(newRemainingGrams, gramsConsumed);
                            newRemainingGrams = Decimal.max(0, newRemainingGrams.minus(gramsConsumed));
                        }
                        if (newRemainingPureGrams !== null) {
                            pureGramsConsumed = toDecimal(toPureGoldGrams(gramsConsumed.toNumber(), refPurity));
                            newRemainingPureGrams = Decimal.max(0, newRemainingPureGrams.minus(pureGramsConsumed));
                        }
                    }

                    // Deduct component balances proportionally on SALES_RETURN memos so partial redemptions track accurately
                    let newGoldBal = toDecimal(memo.goldCreditBalance || 0);
                    let newDiaBal = toDecimal(memo.diamondCreditBalance || 0);
                    let newMakingBal = toDecimal(memo.makingCreditBalance || 0);
                    let newTaxBal = toDecimal(memo.taxCreditBalance || 0);
                    let goldUsedAmt = new Decimal(0);
                    let nonGoldUsedAmt = new Decimal(0);

                    if (memo.memoCategory === 'SALES_RETURN') {
                        const explicitGoldUsed = payment.goldCreditUsed !== undefined ? toDecimal(payment.goldCreditUsed) : (gramsConsumed.gt(0) && rate.gt(0) ? Decimal.min(newGoldBal, gramsConsumed.times(rate)) : new Decimal(0));
                        goldUsedAmt = Decimal.min(newGoldBal, Decimal.min(parsedAmt, explicitGoldUsed));
                        newGoldBal = Decimal.max(0, newGoldBal.minus(goldUsedAmt));
                        let remNonGold = Decimal.max(0, parsedAmt.minus(goldUsedAmt));
                        nonGoldUsedAmt = remNonGold;

                        const takeTax = Decimal.min(newTaxBal, remNonGold);
                        newTaxBal = Decimal.max(0, newTaxBal.minus(takeTax));
                        remNonGold = remNonGold.minus(takeTax);

                        const takeMaking = Decimal.min(newMakingBal, remNonGold);
                        newMakingBal = Decimal.max(0, newMakingBal.minus(takeMaking));
                        remNonGold = remNonGold.minus(takeMaking);

                        const takeDia = Decimal.min(newDiaBal, remNonGold);
                        newDiaBal = Decimal.max(0, newDiaBal.minus(takeDia));
                        remNonGold = remNonGold.minus(takeDia);

                        if (remNonGold.gt(0) && newGoldBal.gt(0)) {
                            const extraGold = Decimal.min(newGoldBal, remNonGold);
                            newGoldBal = Decimal.max(0, newGoldBal.minus(extraGold));
                            goldUsedAmt = goldUsedAmt.plus(extraGold);
                            nonGoldUsedAmt = Decimal.max(0, parsedAmt.minus(goldUsedAmt));
                            if (rate.gt(0) && newRemainingGrams !== null && gramsConsumed.eq(0)) {
                                const eqGrams = Decimal.min(newRemainingGrams, extraGold.dividedBy(rate));
                                gramsConsumed = eqGrams;
                                pureGramsConsumed = toDecimal(toPureGoldGrams(eqGrams.toNumber(), refPurity));
                                newRemainingGrams = Decimal.max(0, newRemainingGrams.minus(eqGrams));
                                if (newRemainingPureGrams !== null) {
                                    newRemainingPureGrams = Decimal.max(0, newRemainingPureGrams.minus(pureGramsConsumed));
                                }
                            }
                        }
                    }

                    // Keep unified 22K normalized hold & component tracking synced
                    const isDepleted = memo.memoCategory === 'SALES_RETURN'
                        ? (newBalance <= 0)
                        : (newBalance <= 0 || (newRemainingGrams !== null && newRemainingGrams.lte(0.0001)));

                    await tx.creditMemo.update({
                        where: { id: memo.id },
                        data: {
                            balance: newBalance,
                            remainingGrams: newRemainingGrams !== null ? Number(newRemainingGrams.toFixed(4)) : null,
                            remainingPureGrams: newRemainingPureGrams !== null ? Number(newRemainingPureGrams.toFixed(4)) : null,
                            goldCreditBalance: Number(newGoldBal.toFixed(2)),
                            diamondCreditBalance: Number(newDiaBal.toFixed(2)),
                            makingCreditBalance: Number(newMakingBal.toFixed(2)),
                            taxCreditBalance: Number(newTaxBal.toFixed(2)),
                            version: { increment: 1 },
                            status: isDepleted ? 'applied' : 'active'
                        }
                    });

                    creditMemoRedemptionCreates.push({
                        creditMemoId: memo.id,
                        redeemedAmount: parsedAmount,
                        goldCreditUsed: Number(goldUsedAmt.toFixed(2)),
                        nonGoldCreditUsed: Number(nonGoldUsedAmt.toFixed(2)),
                        consumedGrams: Number(gramsConsumed.toFixed(4)),
                        consumedPureGrams: Number(pureGramsConsumed.toFixed(4)),
                        status: 'APPLIED'
                    });

                    // Store reference for invoice re-printing with grams and locked rate details (deduplicating existing notes)
                    const memoTag = (rate.gt(0))
                        ? `PAYMENT_REF:credit_memo:${memo.memoId}:${parsedAmount}:GRAMS:${Number(gramsConsumed.toFixed(3))}:PURITY:${refPurity}:RATE:${rate.toNumber()}`
                        : `PAYMENT_REF:credit_memo:${memo.memoId}:${parsedAmount}`;
                    
                    if (orderData.notes && typeof orderData.notes === 'string') {
                        const existingParts = orderData.notes.split('||').filter(p => !p.startsWith(`PAYMENT_REF:credit_memo:${memo.memoId}:`) && p !== `PAYMENT_REF:credit_memo:${memo.memoId}`);
                        orderData.notes = existingParts.length > 0 ? existingParts.join('||') + '||' + memoTag : memoTag;
                    } else {
                        orderData.notes = memoTag;
                    }
                }
            }
        }

        // 3b. Prepare authoritative per-item billing snapshots for 7-day return rate protection
        const orderDiscountTotal = Number(orderData.discount || orderData.discountTotal || 0);
        const rawItemsSubtotalSum = (orderData.items || []).reduce((acc, it) => {
            const sub = Number(it.calculatedPrice?.subtotal ?? it.subtotal ?? ((Number(it.price || 0) / 1.03) * (Number(it.quantity) || 1)));
            return acc + sub;
        }, 0);

        const preparedOrderItemRows = [];
        for (const item of orderData.items || []) {
            const prodId = item.product || item.productId;
            const qty = Number(item.quantity) || 1;
            const dbProd = await tx.product.findUnique({
                where: { id: prodId },
                include: { metalDetails: true, stoneDetails: true }
            });
            const cp = item.calculatedPrice || {};
            const metalType = dbProd?.metalDetails?.metalType || item.metalType || null;
            const purity = dbProd?.metalDetails?.purity || item.purity || null;
            const unitGrossWeight = Number(dbProd?.metalDetails?.grossWeight || item.grossWeight || 0);
            const unitNetWeight = Number(dbProd?.metalDetails?.netWeight || item.netWeight || 0);
            const stoneDetails = Array.isArray(dbProd?.stoneDetails) ? dbProd.stoneDetails : [];
            const unitStoneWeight = stoneDetails.reduce((s, st) => s + Number(st.netWeight || 0), 0);
            const unitDiaCarat = stoneDetails
                .filter(st => String(st.stoneType || '').toLowerCase() === 'diamond')
                .reduce((s, st) => s + (st.carat ? parseFloat(st.carat) : Number(st.netWeight || 0) / 0.2), 0);

            // Authoritative rate at billing time (never use live rates later on returns!)
            let billingMetalRate = Number(cp.currentPurityRate || cp.rateUsed || item.goldRateAtTime || item.metalRate || orderData.metalRate || orderData.currentRate || 0);
            if (billingMetalRate <= 0 && metalType && purity) {
                const rateDoc = await tx.goldRate.findFirst({
                    where: { metal: String(metalType).toLowerCase(), purity: { equals: purity, mode: 'insensitive' } },
                    orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }]
                });
                if (rateDoc) billingMetalRate = Number(rateDoc.ratePerGram);
            }

            const metalValue = Number(cp.metalValue ?? item.metalValue ?? (unitNetWeight * billingMetalRate * qty));
            const stoneVal = Number(cp.stoneValue ?? item.stoneValue ?? (Number(dbProd?.stoneCharges || 0) * qty));
            const hasDiamond = unitDiaCarat > 0 || stoneDetails.some(s => String(s.stoneType || '').toLowerCase() === 'diamond');
            const diamondValue = cp.diamondValue !== undefined ? Number(cp.diamondValue) : (hasDiamond ? stoneVal : 0);
            const otherStoneValue = cp.otherStoneValue !== undefined ? Number(cp.otherStoneValue) : (hasDiamond ? 0 : stoneVal);
            const makingCharges = Number(cp.originalMakingCharge ?? cp.makingCharge ?? item.makingCharge ?? (Number(dbProd?.makingCharges || 0) * (dbProd?.makingChargeType === 'per_gram' ? unitNetWeight : 1) * qty));
            const makingDiscount = Number(cp.discountAmount ?? item.discount ?? 0);
            const itemSub = Number(cp.subtotal ?? item.subtotal ?? ((Number(item.price || 0) / 1.03) * qty));
            const invDiscShare = rawItemsSubtotalSum > 0 ? Number(((itemSub / rawItemsSubtotalSum) * orderDiscountTotal).toFixed(2)) : 0;
            const gstRate = Number(dbProd?.gstRate || 3);
            const taxAmount = Number(cp.gst ?? item.taxAmount ?? Number(((Math.max(0, itemSub - invDiscShare) * gstRate) / 100).toFixed(2)));
            const totalPrice = Number(item.totalAmount ?? (Number(item.price || 0) * qty));

            preparedOrderItemRows.push({
                productId: prodId,
                quantity: qty,
                unitPrice: Number(item.price || 0),
                metalRate: billingMetalRate,
                discount: Number(item.discount || 0),
                taxAmount,
                totalPrice,
                metalType,
                purity,
                grossWeight: Number((unitGrossWeight * qty).toFixed(3)),
                netWeight: Number((unitNetWeight * qty).toFixed(3)),
                stoneWeight: Number((unitStoneWeight * qty).toFixed(3)),
                billingMetalRate,
                metalValue: Number(metalValue.toFixed(2)),
                diamondCarat: Number((unitDiaCarat * qty).toFixed(3)),
                diamondValue: Number(diamondValue.toFixed(2)),
                otherStoneValue: Number(otherStoneValue.toFixed(2)),
                makingCharges: Number(makingCharges.toFixed(2)),
                makingDiscount: Number(makingDiscount.toFixed(2)),
                additionalCharges: Number(item.additionalCharges || 0),
                invoiceDiscountShare: invDiscShare,
                gstRate,
                pricingSnapshot: {
                    unitGrossWeight,
                    unitNetWeight,
                    unitStoneWeight,
                    unitDiaCarat,
                    wastage: Number(dbProd?.wastage || 0),
                    makingChargeType: dbProd?.makingChargeType || 'per_gram',
                    unitMakingCharge: Number(cp.unitMakingCharge || dbProd?.makingCharges || 0),
                    rateUsed: Number(cp.rateUsed || billingMetalRate),
                    currentPurityRate: Number(cp.currentPurityRate || billingMetalRate),
                    rateLock: cp.rateLock || null,
                    schemeLock: cp.schemeLock || null,
                    stoneDetailsSnapshot: stoneDetails
                }
            });
        }

        const order = await tx.pOSOrder.create({
            data: {
                orderNumber,
                storeId: storeId,
                customerId: orderData.customerId || null,
                staffId: orderData.billedBy,
                customerPan: orderData.customerPan || null,
                customerGst: orderData.customerGst || null,
                subTotal: orderData.subTotal || orderData.subtotal || 0,
                taxTotal: orderData.totalGST || orderData.taxTotal || 0,
                discountTotal: orderData.discount || orderData.discountTotal || 0,
                grandTotal: orderData.grandTotal || ((orderData.subTotal || orderData.subtotal || 0) + (orderData.totalGST || orderData.taxTotal || 0) - (orderData.discount || orderData.discountTotal || 0) + (orderData.roundOff || 0)) || 0,
                cashPaid: totalCash,
                cardPaid: totalCard,
                amexPaid: totalAmex,
                upiPaid: totalUpi + totalBank,
                creditUsed: totalCredit + totalCreditMemo + totalSchemeRedemption,
                status: 'completed',
                notes: orderData.notes,
                items: {
                    create: preparedOrderItemRows
                }
            },
            include: {
                staff: { select: { name: true } },
                customer: { select: { id: true, name: true, phone: true, email: true, addresses: true } },
                items: {
                    include: {
                        product: {
                            include: {
                                metalDetails: true,
                                stoneDetails: true,
                                images: true
                            }
                        }
                    }
                }
            }
        });

        // Persist relational CreditMemoRedemption audit records
        if (creditMemoRedemptionCreates.length > 0) {
            await tx.creditMemoRedemption.createMany({
                data: creditMemoRedemptionCreates.map(r => ({
                    ...r,
                    posOrderId: order.id
                }))
            });
        }

        // Link Scheme Redemption to Order
        if (redeemedSchemeIds.length > 0) {
            for (const rSchemeId of redeemedSchemeIds) {
                await tx.scheme.update({
                    where: { id: rSchemeId },
                    data: { redemptionOrderId: order.id }
                });
            }
        }

        // 5. Process Items
        for (const item of order.items) {
            // Centralized Stock Update & Audit Logging
            const stockRes = await inventoryService.updateStock(item.productId, -item.quantity, {
                type: 'sale',
                action: 'ITEM_SOLD',
                referenceId: order.id,
                performedBy: orderData.billedBy,
                notes: `Sold via POS Order #${order.orderNumber}`,
                tx
            });

            // Only mark 'sold' when stock hits 0; keep 'active' when stock remains
            await tx.product.update({
                where: { id: item.productId },
                data: {
                    status: stockRes.afterQuantity > 0 ? 'active' : 'sold'
                }
            });
        }

        // 6. Update Daily Cashbook
        if (totalCash > 0 && cashbookService.updateCashbookOnEventPrisma) {
            await cashbookService.updateCashbookOnEventPrisma(storeId, totalCash, 'cash', 'sale', tx);
        }
        if (totalOnline > 0 && cashbookService.updateCashbookOnEventPrisma) {
            await cashbookService.updateCashbookOnEventPrisma(storeId, totalOnline, 'upi', 'sale', tx);
        }

        // 7. Handle Customer Credit (Udhar)
        if (totalCredit > 0) {
            if (!orderData.customerId) throw new Error('Customer ID is required for credit (Udhar) sales');

            if (cashbookService.updateCashbookOnEventPrisma) {
                await cashbookService.updateCashbookOnEventPrisma(storeId, totalCredit, 'credit', 'sale', tx);
            }

            if (ledgerService.recordTransactionPrisma) {
                await ledgerService.recordTransactionPrisma({
                    customerId: orderData.customerId,
                    type: 'debit',
                    amount: totalCredit,
                    transactionType: 'sale',
                    referenceId: order.id,
                    referenceModel: 'POSOrder',
                    notes: `Credit sale from Order ${order.orderNumber}`,
                    performedBy: orderData.billedBy
                }, tx);
            }
        }

        // 7b. Handle Customer Credit Memo redemption in Ledger
        if (totalCreditMemo > 0 && orderData.customerId && ledgerService.recordTransactionPrisma) {
            await ledgerService.recordTransactionPrisma({
                customerId: orderData.customerId,
                type: 'debit',
                amount: totalCreditMemo,
                transactionType: 'credit_memo_redemption',
                referenceId: order.id,
                referenceModel: 'POSOrder',
                paymentMethod: 'credit_memo',
                notes: `Advance adjusted via Credit Memo in Order ${order.orderNumber}`,
                performedBy: orderData.billedBy
            }, tx);
        }

        // 8. Award loyalty points & send Email
        let user = null;
        if (orderData.customerId) {
            user = await tx.user.findUnique({ where: { id: orderData.customerId } });
            if (user && loyaltyService.awardPointsPrisma) {
                await loyaltyService.awardPointsPrisma(user.id, orderData.grandTotal, tx);
            }
        }

        order.payments = orderData.payments || [];
        order.customer = order.customer || user || orderData.customer || null;

        const recipientEmail = (user && user.email) || orderData.customerEmail || orderData.customer?.email;
        if (recipientEmail) {
            try {
                const recipientName = (user && user.name) || orderData.customerName || orderData.customer?.name || 'Valued Customer';
                const emailContent = generatePOSBillEmail(order, recipientName);
                await sendEmail({
                    to: recipientEmail,
                    emailType: 'customer',
                    subject: emailContent.subject,
                    text: emailContent.text,
                    html: emailContent.html
                });
            } catch (err) {
                console.error(`Failed to queue POS email for ${recipientEmail}: ${err.message}`);
            }
        }

        return order;
    }, { maxWait: 10000, timeout: 30000 });
};

const getStoreOrders = async (shop_id, query = {}) => {
    const { page = 1, limit = 20, search = '', startDate, endDate } = query;
    const skip = (Number(page) - 1) * Number(limit);

    // Resolve store UUID
    let storeId = shop_id;
    const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(shop_id);
    if (!isUUID) {
        const store = await prisma.store.findUnique({ where: { shop_id } });
        if (store) storeId = store.id;
    }

    const where = { storeId: storeId };

    if (startDate && endDate) {
        let s = new Date(startDate);
        let e = new Date(endDate);
        if (isNaN(s.getTime())) s = new Date();
        if (isNaN(e.getTime())) e = new Date();
        if (s > e) { const tmp = s; s = e; e = tmp; }
        where.createdAt = { gte: s, lte: e };
    }

    if (search) {
        where.OR = [
            { orderNumber: { contains: search, mode: 'insensitive' } },
            { customer: { name: { contains: search, mode: 'insensitive' } } },
            { customer: { phone: { contains: search, mode: 'insensitive' } } }
        ];
    }

    const items = await prisma.pOSOrder.findMany({
        where,
        include: {
            staff: { select: { name: true } },
            customer: { select: { id: true, name: true, phone: true, email: true, addresses: true } },
            items: { include: { product: { include: { metalDetails: true, stoneDetails: true } } } }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: Number(limit)
    });

    const total = await prisma.pOSOrder.count({ where });

    return {
        items,
        pagination: {
            totalItems: total,
            currentPage: Number(page),
            totalPages: Math.ceil(total / Number(limit))
        }
    };
};

const getOrderById = async (id, db = prisma) => {
    return await db.pOSOrder.findUnique({
        where: { id },
        include: {
            staff: { select: { name: true } },
            customer: { select: { id: true, name: true, phone: true, email: true, addresses: true } },
            items: { include: { product: { include: { metalDetails: true, stoneDetails: true } } } }
        }
    });
};

const getStoreAnalytics = async (shop_id, startDate, endDate, includeOnline = false) => {
    // Resolve store UUID
    let storeId = undefined;
    if (shop_id) {
        storeId = shop_id;
        const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(shop_id);
        if (!isUUID) {
            const store = await prisma.store.findUnique({ where: { shop_id } });
            if (store) storeId = store.id;
        }
    }

    let startDateTime = new Date(startDate);
    let endDateTime = new Date(endDate);
    if (isNaN(startDateTime.getTime())) startDateTime = new Date();
    if (isNaN(endDateTime.getTime())) endDateTime = new Date();
    if (startDateTime > endDateTime) {
        const temp = startDateTime;
        startDateTime = endDateTime;
        endDateTime = temp;
    }

    const stats = await prisma.pOSOrder.aggregate({
        where: {
            ...(storeId ? { storeId: storeId } : {}),
            createdAt: { gte: startDateTime, lte: endDateTime },
            status: 'completed'
        },
        _sum: {
            grandTotal: true,
            taxTotal: true
        },
        _count: {
            id: true
        }
    });

    const imitationStats = await prisma.imitationSale.aggregate({
        where: {
            createdAt: { gte: startDateTime, lte: endDateTime }
        },
        _sum: { grandTotal: true },
        _count: { id: true }
    });

    const creditMemoStats = await prisma.creditMemo.aggregate({
        where: {
            createdAt: { gte: startDateTime, lte: endDateTime }
        },
        _sum: { originalAmount: true },
        _count: { id: true }
    });

    // Fetch full POS Orders with line items, metalDetails and stoneDetails
    const posOrdersRaw = await prisma.pOSOrder.findMany({
        where: {
            ...(storeId ? { storeId: storeId } : {}),
            createdAt: { gte: startDateTime, lte: endDateTime },
            status: 'completed'
        },
        include: {
            items: {
                include: {
                    product: {
                        include: {
                            metalDetails: true,
                            stoneDetails: true
                        }
                    }
                }
            }
        },
        orderBy: { createdAt: 'asc' }
    });

    // Fetch Gold Bar Sales
    const goldBarSalesRaw = await prisma.goldBarSale.findMany({
        where: {
            createdAt: { gte: startDateTime, lte: endDateTime },
            status: { not: 'cancelled' }
        },
        orderBy: { createdAt: 'asc' }
    });

    const imitationSalesRaw = await prisma.imitationSale.findMany({
        where: { createdAt: { gte: startDateTime, lte: endDateTime } },
        select: { createdAt: true, grandTotal: true },
        orderBy: { createdAt: 'asc' }
    });

    const creditMemosRaw = await prisma.creditMemo.findMany({
        where: { createdAt: { gte: startDateTime, lte: endDateTime } },
        select: { createdAt: true, originalAmount: true },
        orderBy: { createdAt: 'asc' }
    });

    const repairsRaw = await prisma.repair.findMany({
        where: {
            createdAt: { gte: startDateTime, lte: endDateTime },
            ...(storeId ? { storeId: storeId } : {})
        },
        select: { createdAt: true, actualCost: true, estimatedCost: true, status: true },
        orderBy: { createdAt: 'asc' }
    });

    const onlineOrdersRaw = includeOnline ? await prisma.order.findMany({
        where: { createdAt: { gte: startDateTime, lte: endDateTime }, paymentStatus: 'completed' },
        select: { createdAt: true, grandTotal: true },
        orderBy: { createdAt: 'asc' }
    }) : [];

    // Customer tracking
    const uniqueCustomerIds = new Set();
    posOrdersRaw.forEach(order => {
        if (order.customerId) uniqueCustomerIds.add(order.customerId);
    });
    const totalCustomers = uniqueCustomerIds.size;

    // Detailed categorization: Gold Products vs Diamond Products
    let goldProductSalesTotal = 0;
    let goldProductCount = 0;
    let goldProductWeightTotal = 0;

    let diamondProductSalesTotal = 0;
    let diamondProductCount = 0;
    let diamondProductCaratTotal = 0;

    // Data lists for timeline grouping
    const goldTimePoints = [];
    const diamondTimePoints = [];
    const overallTimePoints = [];

    posOrdersRaw.forEach(order => {
        let orderRawGold = 0;
        let orderRawDiamond = 0;
        const grandTotal = Number(order.grandTotal || 0);

        if (order.items && order.items.length > 0) {
            order.items.forEach(item => {
                const prod = item.product;
                const itemTotal = Number(item.totalPrice != null ? item.totalPrice : (Number(item.unitPrice || 0) * (item.quantity || 1)));
                const qty = Number(item.quantity || 1);

                // Identify if product is a genuine Diamond product
                const hasDiamonds = (prod?.stoneDetails || []).some(s =>
                    (s.stoneType || '').trim().toLowerCase() === 'diamond'
                ) || (prod?.productType || '').toLowerCase().includes('diamond');

                if (hasDiamonds) {
                    orderRawDiamond += itemTotal;
                    diamondProductCount += qty;
                    const carats = (prod?.stoneDetails || []).reduce((c, s) => {
                        const isDia = (s.stoneType || '').trim().toLowerCase() === 'diamond';
                        return c + (isDia ? Number(s.carat || 0) : 0);
                    }, 0);
                    diamondProductCaratTotal += carats * qty;
                } else {
                    orderRawGold += itemTotal;
                    goldProductCount += qty;
                    const wt = Number(prod?.metalDetails?.netWeight || prod?.metalDetails?.grossWeight || 0);
                    goldProductWeightTotal += wt * qty;
                }
            });

            // Reconcile order level grandTotal into gold vs diamond revenue
            const totalRaw = orderRawGold + orderRawDiamond;
            let orderGold = 0;
            let orderDiamond = 0;

            if (totalRaw > 0) {
                orderDiamond = Number((grandTotal * (orderRawDiamond / totalRaw)).toFixed(2));
                orderGold = Number((grandTotal - orderDiamond).toFixed(2));
            } else if (orderRawDiamond > 0) {
                orderDiamond = grandTotal;
            } else {
                orderGold = grandTotal;
            }

            diamondProductSalesTotal += orderDiamond;
            goldProductSalesTotal += orderGold;

            if (orderGold > 0) goldTimePoints.push({ createdAt: order.createdAt, amount: orderGold });
            if (orderDiamond > 0) diamondTimePoints.push({ createdAt: order.createdAt, amount: orderDiamond });
        } else {
            // Fallback for orders without item breakdown: attribute to Gold
            goldProductSalesTotal += grandTotal;
            goldProductCount += 1;
            if (grandTotal > 0) goldTimePoints.push({ createdAt: order.createdAt, amount: grandTotal });
        }

        overallTimePoints.push({ createdAt: order.createdAt, amount: grandTotal });
    });

    // Gold Bar totals & time points
    let goldBarSalesTotal = 0;
    let goldBarCount = goldBarSalesRaw.length;
    let goldBarWeightTotal = 0;
    let goldBarQuantityTotal = 0;
    const goldBarTimePoints = [];

    goldBarSalesRaw.forEach(sale => {
        const amt = Number(sale.grandTotal || 0);
        const wt = Number(sale.netWeight || sale.grossWeight || 0);
        const qty = Number(sale.quantity || 1);

        goldBarSalesTotal += amt;
        goldBarWeightTotal += wt;
        goldBarQuantityTotal += qty;

        goldBarTimePoints.push({ createdAt: sale.createdAt, amount: amt });
        overallTimePoints.push({ createdAt: sale.createdAt, amount: amt });
    });

    // Imitation time points into overall
    imitationSalesRaw.forEach(sale => {
        overallTimePoints.push({ createdAt: sale.createdAt, amount: Number(sale.grandTotal || 0) });
    });

    // Repair services totals & time points
    let repairSalesTotal = 0;
    let repairCount = (repairsRaw || []).length;
    const repairTimePoints = [];

    (repairsRaw || []).forEach(r => {
        const amt = Number(r.actualCost != null && Number(r.actualCost) > 0 ? r.actualCost : (r.estimatedCost || 0));
        repairSalesTotal += amt;
        repairTimePoints.push({ createdAt: r.createdAt, amount: amt });
        if (amt > 0) {
            overallTimePoints.push({ createdAt: r.createdAt, amount: amt });
        }
    });

    // Dynamic Chart Grouping Logic
    const diffTime = Math.abs(endDateTime - startDateTime);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    const getTimeLabel = (dateObj) => {
        if (diffDays <= 1) {
            const hr = dateObj.getHours();
            return `${hr % 12 || 12}${hr < 12 ? 'am' : 'pm'}`;
        } else if (diffDays <= 7) {
            return dateObj.toLocaleDateString('en-US', { weekday: 'short' });
        } else if (diffDays <= 31) {
            return dateObj.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
        } else {
            return dateObj.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        }
    };

    const sortByTime = (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();

    const groupDataByTime = (data) => {
        const sorted = [...(data || [])].sort(sortByTime);
        const map = new Map();
        sorted.forEach(item => {
            const date = new Date(item.createdAt);
            const label = getTimeLabel(date);
            map.set(label, (map.get(label) || 0) + Number(item.amount || item.grandTotal || item.originalAmount || 0));
        });

        const arr = Array.from(map, ([name, sales]) => ({ name, sales: Math.round(sales) }));
        return arr;
    };

    // Multi-series All Products chart data (chronologically ordered)
    const combinedProductEvents = [
        ...goldTimePoints.map(p => ({ createdAt: p.createdAt, category: 'gold', amount: p.amount })),
        ...diamondTimePoints.map(p => ({ createdAt: p.createdAt, category: 'diamond', amount: p.amount })),
        ...goldBarTimePoints.map(p => ({ createdAt: p.createdAt, category: 'goldBar', amount: p.amount })),
        ...imitationSalesRaw.map(p => ({ createdAt: p.createdAt, category: 'imitation', amount: Number(p.grandTotal || 0) })),
        ...repairTimePoints.map(p => ({ createdAt: p.createdAt, category: 'repair', amount: p.amount }))
    ].sort(sortByTime);

    const allProductsMap = new Map();
    combinedProductEvents.forEach(evt => {
        const date = new Date(evt.createdAt);
        const label = getTimeLabel(date);

        if (!allProductsMap.has(label)) {
            allProductsMap.set(label, { name: label, gold: 0, diamond: 0, goldBar: 0, imitation: 0, repair: 0, total: 0 });
        }
        const entry = allProductsMap.get(label);
        const val = Math.round(Number(evt.amount || 0));
        entry[evt.category] = (entry[evt.category] || 0) + val;
        entry.total = (entry.total || 0) + val;
    });
    const allProductsChart = Array.from(allProductsMap.values());

    // Month-wise aggregation chart
    const monthMap = new Map();
    overallTimePoints.sort(sortByTime).forEach(item => {
        const date = new Date(item.createdAt);
        const monthLabel = date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        if (!monthMap.has(monthLabel)) {
            monthMap.set(monthLabel, { name: monthLabel, sales: 0, orders: 0 });
        }
        const mEntry = monthMap.get(monthLabel);
        mEntry.sales += Math.round(Number(item.amount || 0));
        mEntry.orders += 1;
    });
    const monthWiseChart = Array.from(monthMap.values());

    // Year-wise chart grouping
    const yearMap = new Map();
    overallTimePoints.sort(sortByTime).forEach(item => {
        const date = new Date(item.createdAt);
        const yr = String(date.getFullYear());
        if (!yearMap.has(yr)) {
            yearMap.set(yr, { name: yr, sales: 0, orders: 0 });
        }
        const yrEntry = yearMap.get(yr);
        yrEntry.sales += Math.round(Number(item.amount || 0));
        yrEntry.orders += 1;
    });
    const yearWiseChart = Array.from(yearMap.values()).sort((a, b) => a.name.localeCompare(b.name));

    // Date-wise granular timeline chart
    const dateWiseMap = new Map();
    overallTimePoints.sort(sortByTime).forEach(item => {
        const date = new Date(item.createdAt);
        let label = '';
        if (diffDays <= 1) {
            const hr = date.getHours();
            label = `${hr % 12 || 12}${hr < 12 ? 'am' : 'pm'}`;
        } else {
            label = date.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
        }

        if (!dateWiseMap.has(label)) {
            dateWiseMap.set(label, { name: label, sales: 0, orders: 0 });
        }
        const dEntry = dateWiseMap.get(label);
        dEntry.sales += Math.round(Number(item.amount || 0));
        dEntry.orders += 1;
    });
    const dateWiseChart = Array.from(dateWiseMap.values());

    const charts = {
        gold: groupDataByTime(goldTimePoints),
        diamond: groupDataByTime(diamondTimePoints),
        goldBar: groupDataByTime(goldBarTimePoints),
        overall: groupDataByTime(overallTimePoints),
        imitation: groupDataByTime(imitationSalesRaw),
        credit: groupDataByTime(creditMemosRaw),
        repair: groupDataByTime(repairTimePoints),
        allProducts: allProductsChart,
        dateWise: dateWiseChart,
        monthWise: monthWiseChart,
        yearWise: yearWiseChart
    };

    // Safe Numeric Conversions (Prisma Decimal handles safely)
    const posOrdersTotalNum = Number(stats._sum.grandTotal || 0);
    const posTaxTotalNum = Number(stats._sum.taxTotal || 0);
    const imitationTotalNum = Number(imitationStats._sum.grandTotal || 0);
    const creditMemoTotalNum = Number(creditMemoStats._sum.originalAmount || 0);

    const combinedTotalSales = posOrdersTotalNum + Number(goldBarSalesTotal || 0) + imitationTotalNum + repairSalesTotal;

    return [{
        totalSales: Number(combinedTotalSales.toFixed(2)),
        posOrdersTotal: Number(posOrdersTotalNum.toFixed(2)),
        orderCount: (stats._count.id || 0) + goldBarCount + (imitationStats._count.id || 0) + repairCount,
        totalGST: Number(posTaxTotalNum.toFixed(2)),

        // Gold Products
        goldProductSalesTotal: Number(goldProductSalesTotal.toFixed(2)),
        goldProductCount,
        goldProductWeightTotal: Number(goldProductWeightTotal.toFixed(3)),

        // Diamond Products
        diamondProductSalesTotal: Number(diamondProductSalesTotal.toFixed(2)),
        diamondProductCount,
        diamondProductCaratTotal: Number(diamondProductCaratTotal.toFixed(3)),

        // Gold Bars
        goldBarSalesTotal: Number(goldBarSalesTotal.toFixed(2)),
        goldBarCount,
        goldBarWeightTotal: Number(goldBarWeightTotal.toFixed(3)),
        goldBarQuantityTotal,

        // Imitation & Credit Memos & Repairs
        imitationSalesTotal: Number(imitationTotalNum.toFixed(2)),
        imitationCount: imitationStats._count.id || 0,
        creditMemoTotal: Number(creditMemoTotalNum.toFixed(2)),
        creditMemoCount: creditMemoStats._count.id || 0,
        repairSalesTotal: Number(repairSalesTotal.toFixed(2)),
        repairCount,

        totalCustomers: totalCustomers || 0,
        charts
    }];
};

const processReturn = async (orderId, returnData, performedBy) => {
    const salesReturnService = require('../sales-return/salesReturn.service');
    const order = await prisma.pOSOrder.findUnique({
        where: { id: orderId },
        select: { id: true, storeId: true, customerId: true }
    });
    if (!order) throw ApiError.notFound('Order not found');

    const idempotencyKey = returnData.idempotencyKey || `legacy_${orderId}_${Date.now()}`;
    const result = await salesReturnService.createReturn({
        idempotencyKey,
        channel: 'POS',
        orderId: order.id,
        customerId: returnData.customerId || order.customerId,
        storeId: returnData.storeId || order.storeId,
        refundMethod: returnData.refundMethod || 'CREDIT_MEMO',
        approveInspectionNow: Boolean(returnData.approveInspectionNow),
        notes: returnData.notes,
        overrideReason: returnData.overrideReason,
        managerOverride: returnData.managerOverride,
        items: (returnData.items || []).map(i => ({
            orderItemId: i.orderItemId || i.itemId,
            returnMode: i.returnMode || 'FULL',
            returnedQty: i.returnedQty,
            returnedNetWeight: i.returnedNetWeight,
            returnedDiamondCarat: i.returnedDiamondCarat,
            condition: i.condition || 'GOOD',
            deductionAmount: i.deductionAmount || 0,
            inspectionNotes: i.reason || i.inspectionNotes
        }))
    }, { id: performedBy }, returnData.storeId || order.storeId);

    return result.salesReturn;
};

const updateOrder = async (orderId, orderData) => {
    return await prisma.$transaction(async (tx) => {
        const existingOrder = await tx.pOSOrder.findUnique({
            where: { id: orderId },
            include: { items: true }
        });
        if (!existingOrder) throw new Error('Order not found');

        // Restore old stock
        for (const item of existingOrder.items) {
            await inventoryService.updateStock(item.productId, item.quantity, {
                type: 'adjustment',
                action: 'POS_ORDER_EDIT',
                referenceId: existingOrder.id,
                performedBy: orderData.billedBy,
                notes: 'Restored stock for POS order edit',
                tx
            });
            await tx.product.update({
                where: { id: item.productId },
                data: { status: 'available' }
            });
        }

        // Delete old items
        await tx.pOSOrderItem.deleteMany({ where: { posOrderId: orderId } });

        // Calculate new payments
        let totalCash = 0;
        let totalCard = 0;
        let totalAmex = 0;
        let totalUpi = 0;
        let totalCredit = 0;

        for (const payment of orderData.payments || []) {
            const amt = Number(payment.amount) || 0;
            if (payment.method === 'cash') totalCash += amt;
            else if (payment.method === 'amex') totalAmex += amt;
            else if (payment.method === 'card') totalCard += amt;
            else if (['upi', 'online', 'bank_transfer', 'neft_rtgs', 'neft', 'rtgs'].includes(payment.method)) totalUpi += amt;
            else if (payment.method === 'credit' || payment.method === 'udhar') totalCredit += amt;
        }

        // Update the order details
        const updatedOrder = await tx.pOSOrder.update({
            where: { id: orderId },
            data: {
                customerId: orderData.customerId || null,
                staffId: orderData.billedBy,
                subTotal: orderData.subTotal || 0,
                taxTotal: orderData.totalGST || 0,
                discountTotal: orderData.discount || 0,
                grandTotal: orderData.grandTotal || 0,
                cashPaid: totalCash,
                cardPaid: totalCard,
                amexPaid: totalAmex,
                upiPaid: totalUpi,
                creditUsed: totalCredit,
                notes: orderData.notes,
                items: {
                    create: orderData.items.map(item => ({
                        productId: item.product || item.productId || item.id, // accommodate payload formats
                        quantity: 1,
                        unitPrice: item.price || item.unitPrice || 0,
                        metalRate: item.goldRateAtTime || item.metalRate || orderData.metalRate || orderData.currentRate || 0,
                        discount: item.discount || 0,
                        taxAmount: item.taxAmount || 0,
                        totalPrice: item.totalAmount || item.totalPrice || 0
                    }))
                }
            },
            include: { items: true }
        });

        // Deduct new stock
        for (const item of updatedOrder.items) {
            await inventoryService.updateStock(item.productId, -item.quantity, {
                type: 'sale',
                action: 'POS_ORDER_EDIT',
                referenceId: updatedOrder.id,
                performedBy: orderData.billedBy,
                notes: 'Sold via Edited POS Order',
                tx
            });
            await tx.product.update({
                where: { id: item.productId },
                data: { status: 'sold' }
            });
        }

        // Reconcile Ledgers / Cashbook
        const cashDiff = totalCash - Number(existingOrder.cashPaid);
        if (cashDiff !== 0 && cashbookService.updateCashbookOnEventPrisma) {
            await cashbookService.updateCashbookOnEventPrisma(existingOrder.storeId, cashDiff, 'cash', cashDiff > 0 ? 'sale' : 'refund', tx);
        }

        const onlineDiff = totalOnline - Number(existingOrder.cardPaid);
        if (onlineDiff !== 0 && cashbookService.updateCashbookOnEventPrisma) {
            await cashbookService.updateCashbookOnEventPrisma(existingOrder.storeId, onlineDiff, 'upi', onlineDiff > 0 ? 'sale' : 'refund', tx);
        }

        const creditDiff = totalCredit - Number(existingOrder.creditUsed);
        if (creditDiff !== 0) {
            if (!orderData.customerId && creditDiff > 0) throw new Error('Customer ID required for credit sales');
            if (cashbookService.updateCashbookOnEventPrisma) {
                await cashbookService.updateCashbookOnEventPrisma(existingOrder.storeId, creditDiff, 'credit', creditDiff > 0 ? 'sale' : 'refund', tx);
            }
            if (ledgerService.recordTransactionPrisma && orderData.customerId) {
                await ledgerService.recordTransactionPrisma({
                    customerId: orderData.customerId,
                    type: creditDiff > 0 ? 'debit' : 'credit',
                    amount: Math.abs(creditDiff),
                    transactionType: 'sale',
                    referenceId: updatedOrder.id,
                    referenceModel: 'POSOrder',
                    notes: 'Credit adjustment for POS Order Edit',
                    performedBy: orderData.billedBy
                }, tx);
            }
        }

        return await getOrderById(existingOrder.id, tx);
    }, { maxWait: 10000, timeout: 30000 });
};

const checkUtrAvailability = async (utr) => {
    const dup = await findDuplicateUtr(prisma, utr);
    if (dup && dup.isDuplicate) {
        return { isAvailable: false, message: dup.message, details: dup };
    }
    return { isAvailable: true, message: 'UTR number is available and valid.' };
};

/**
 * Restore exact CreditMemo balances, remainingGrams, and per-purity buckets when
 * a subsequent POS purchase is fully or partially cancelled (Scenario 10.17 & 10.18).
 */
const reverseCreditMemoRedemptionsForOrder = async (posOrderId, ratio = 1, externalTx = null) => {
    const exec = async (tx) => {
        const clampedRatio = Math.min(1, Math.max(0, Number(ratio) || 0));
        if (clampedRatio <= 0) return [];

        const redemptions = await tx.creditMemoRedemption.findMany({
            where: { posOrderId, status: 'APPLIED' }
        });
        if (!redemptions || redemptions.length === 0) return [];

        const restored = [];
        for (const red of redemptions) {
            await tx.$queryRaw`SELECT id FROM "CreditMemo" WHERE id = ${red.creditMemoId} FOR UPDATE`;
            const memo = await tx.creditMemo.findUnique({ where: { id: red.creditMemoId } });
            if (!memo) continue;

            const restoreAmt = roundTo2(Number(red.redeemedAmount || 0) * clampedRatio);
            const restoreGoldAmt = roundTo2(Number(red.goldCreditUsed || 0) * clampedRatio);
            const restoreNonGoldAmt = roundTo2(Number(red.nonGoldCreditUsed || 0) * clampedRatio);
            const restoreGrams = roundTo4(Number(red.consumedGrams || 0) * clampedRatio);
            const restorePureGrams = roundTo4(Number(red.consumedPureGrams || 0) * clampedRatio);

            const nextBalance = Math.min(Number(memo.originalAmount || 0), roundTo2(Number(memo.balance || 0) + restoreAmt));
            const nextRemGrams = memo.remainingGrams !== null
                ? Math.min(Number(memo.lockedGrams || nextBalance), roundTo4(Number(memo.remainingGrams || 0) + restoreGrams))
                : null;
            const nextRemPure = memo.remainingPureGrams !== null
                ? Math.min(Number(memo.lockedPureGrams || 999999), roundTo4(Number(memo.remainingPureGrams || 0) + restorePureGrams))
                : null;

            const origBreakdown = memo.returnMetadata?.breakdown || {};
            const maxGoldBal = Number(origBreakdown.goldCreditAmount ?? memo.originalAmount ?? 999999999);
            const maxTaxBal = Number(origBreakdown.taxAdjustmentAmount ?? 999999999);
            const maxMakingBal = Number(origBreakdown.makingCreditAmount ?? 999999999);
            const maxDiaBal = Number(origBreakdown.diamondCreditAmount ?? 999999999);

            const nextGoldBal = Math.min(maxGoldBal, roundTo2(Number(memo.goldCreditBalance || 0) + restoreGoldAmt));
            let remNonGoldRestore = restoreNonGoldAmt;

            const addDia = Math.min(Math.max(0, maxDiaBal - Number(memo.diamondCreditBalance || 0)), remNonGoldRestore);
            const nextDiaBal = roundTo2(Number(memo.diamondCreditBalance || 0) + addDia);
            remNonGoldRestore = roundTo2(remNonGoldRestore - addDia);

            const addMaking = Math.min(Math.max(0, maxMakingBal - Number(memo.makingCreditBalance || 0)), remNonGoldRestore);
            const nextMakingBal = roundTo2(Number(memo.makingCreditBalance || 0) + addMaking);
            remNonGoldRestore = roundTo2(remNonGoldRestore - addMaking);

            const addTax = Math.min(Math.max(0, maxTaxBal - Number(memo.taxCreditBalance || 0)), remNonGoldRestore);
            const nextTaxBal = roundTo2(Number(memo.taxCreditBalance || 0) + addTax);

            await tx.creditMemo.update({
                where: { id: memo.id },
                data: {
                    balance: nextBalance,
                    remainingGrams: nextRemGrams,
                    remainingPureGrams: nextRemPure,
                    goldCreditBalance: nextGoldBal,
                    diamondCreditBalance: nextDiaBal,
                    makingCreditBalance: nextMakingBal,
                    taxCreditBalance: nextTaxBal,
                    version: { increment: 1 },
                    status: nextBalance > 0 ? 'active' : memo.status
                }
            });

            if (clampedRatio >= 0.9999) {
                await tx.creditMemoRedemption.update({
                    where: { id: red.id },
                    data: { status: 'REVERSED' }
                });
            }

            restored.push({ memoId: memo.memoId, restoredAmount: restoreAmt, restoredGrams: restoreGrams });
        }
        return restored;
    };

    return externalTx ? exec(externalTx) : prisma.$transaction(exec);
};

module.exports = {
    createOrder,
    updateOrder,
    getStoreOrders,
    getOrderById,
    getStoreAnalytics,
    processReturn,
    calculateCartPrice,
    checkUtrAvailability,
    reverseCreditMemoRedemptionsForOrder
};
