// Behavior of the mock Instamart tools. Inputs and output shapes follow Swiggy's published
// Instamart MCP reference (mcp.swiggy.com/builders/docs/reference/instamart).
import { ToolError } from '../../core/errors.ts';
import { newId, round2 } from '../../core/util.ts';
import type { Catalog, Product, Variation } from './catalog.ts';
import type { Address, CartItem, InstamartState, Order } from './state.ts';

const MIN_ORDER_INR = 99;
const MAX_ORDER_INR = 10_000;
const FREE_DELIVERY_FROM_INR = 199;
const DELIVERY_FEE_INR = 30;
const DELIVERY_MS = 15 * 60_000;
const PAGE_SIZE = 20;
const DEFAULT_MAX_QUANTITY = 99;
const PAYMENT_METHOD = 'SwiggyPay';

const DEFAULT_ADDRESS: Address = {
  id: 'addr_home_01',
  addressLine: 'Flat 101, Sample Residency, Example Road, Bengaluru 560000',
  phoneNumber: '+91-90000-00000',
  addressCategory: 'HOME',
  addressTag: 'Home',
  area: 'Example Road',
  name: 'Demo User',
  city: 'Bengaluru',
};

interface NewAddress {
  addressLine: string;
  city: string;
  addressCategory: string;
  addressTag?: string;
  locality?: string;
  userName: string;
  userPhone: string;
}

const money = (n: number) => round2(n).toFixed(2);

/** The tools themselves: catalog plus saved state, in the shapes the real store returns. */
export class InstamartStore {
  private state: InstamartState;
  private catalog: Catalog;
  private bySpin = new Map<string, { product: Product; variation: Variation }>();
  /** The week's clock: orders are placed and delivered in its time. */
  private now: () => number;

  constructor(state: InstamartState, catalog: Catalog, now: () => number = Date.now) {
    this.state = state;
    this.catalog = catalog;
    this.now = now;
    for (const product of catalog.products) for (const variation of product.variations) this.bySpin.set(variation.spinId, { product, variation });
    if (!state.addresses().length) state.insertAddress(DEFAULT_ADDRESS);
  }

  private known(spinId: string) {
    const hit = this.bySpin.get(spinId);
    if (!hit) throw new ToolError('NOT_FOUND', `unknown spinId ${spinId}`);
    return hit;
  }

  private stockOf(v: Variation): number {
    return this.state.stockOverride(v.spinId) ?? v.stock;
  }

  private priceOf(v: Variation): { mrp: number; offerPrice: number } {
    return { mrp: v.price.mrp, offerPrice: this.state.priceOverride(v.spinId) ?? v.price.offerPrice };
  }

  private address(id: string): Address {
    const hit = this.state.addresses().find((a) => a.id === id);
    if (!hit) throw new ToolError('NOT_FOUND', `unknown addressId ${id}`);
    return hit;
  }

  private order(orderId: string): Order {
    const hit = this.state.order(orderId);
    if (!hit) throw new ToolError('NOT_FOUND', `unknown orderId ${orderId}`);
    return hit;
  }

  // ---- chaos hooks (admin endpoint only, never MCP tools) --------------------
  setPrice(spinId: string, offerPrice: number): void {
    this.state.setPrice(this.known(spinId).variation.spinId, offerPrice);
  }

  setStock(spinId: string, stock: number): void {
    this.state.setStock(this.known(spinId).variation.spinId, stock);
  }

  // ---- addresses -------------------------------------------------------------
  getAddresses() {
    const addresses = this.state.addresses().map(({ id, addressLine, phoneNumber, addressCategory, addressTag }) => ({ id, addressLine, phoneNumber, addressCategory, addressTag }));
    return {
      addresses,
      pagination: { page: 1, pageSize: addresses.length, total: addresses.length, totalPages: 1, hasMore: false },
      resolution: {
        defaultAddressId: addresses[0]?.id,
        resolutionSource: addresses.length ? 'ranked_saved_address' : 'no_saved_address',
        needsUserClarification: false,
        candidateAddressIds: addresses.map((a) => a.id),
      },
    };
  }

  createAddress({ addressLine, city, addressCategory, addressTag, locality = '', userName, userPhone }: NewAddress) {
    const id = newId('addr');
    this.state.insertAddress({ id, addressLine, city, addressCategory, addressTag, area: locality, name: userName, phoneNumber: userPhone });
    return { addressId: id };
  }

  deleteAddress({ addressId }: { addressId: string }) {
    if (!this.state.deleteAddress(addressId)) throw new ToolError('NOT_FOUND', `unknown addressId ${addressId}`);
    return { statusCode: 0, statusMessage: 'Address deleted' };
  }

  // ---- discovery -------------------------------------------------------------
  private listing(p: Product) {
    const variations = p.variations.map((v) => ({ ...v, stock: undefined, price: this.priceOf(v), isInStockAndAvailable: this.stockOf(v) > 0 }));
    const inStock = variations.some((v) => v.isInStockAndAvailable);
    // `description` is the product page text: free text a seller controls, so Alfred treats it as untrusted.
    const { productId, parentProductId, displayName, brand, badges, description } = p;
    return { productId, parentProductId, displayName, brand, badges, description, isPromoted: p.isPromoted ?? false, inStock, isAvail: inStock, variations };
  }

  searchProducts({ query, addressId, offset = 0 }: { query: string; addressId?: string; offset?: number }) {
    const terms = query.toLowerCase().split(/[\s_]+/).filter(Boolean);
    if (!terms.length) throw new ToolError('INVALID_ARGS', 'query cannot be empty');
    if (addressId) this.address(addressId);
    const hits = this.catalog.products.filter((p) => {
      const text = `${p.displayName} ${p.brand} ${p.category} ${p.ingredientId ?? ''}`.toLowerCase().replaceAll('_', ' ');
      return terms.every((t) => text.includes(t));
    });
    hits.sort((a, b) => Number(b.isPromoted ?? false) - Number(a.isPromoted ?? false));
    const page = hits.slice(offset, offset + PAGE_SIZE);
    const next = offset + page.length;
    return { nextOffset: next < hits.length ? String(next) : '', products: page.map((p) => this.listing(p)) };
  }

  goToItems({ addressId }: { addressId: string }) {
    this.address(addressId);
    const bought = new Set(this.state.recentOrders(5).flatMap((o) => o.items.map((i) => i.productId)));
    return { nextOffset: '', products: this.catalog.products.filter((p) => bought.has(p.productId)).map((p) => this.listing(p)) };
  }

  // ---- cart ------------------------------------------------------------------
  private item(spinId: string, quantity: number): CartItem {
    const { product, variation: v } = this.known(spinId);
    const price = this.priceOf(v);
    return {
      spinId,
      skuId: v.skuId,
      productId: product.productId,
      itemName: v.displayName,
      itemVariant: v.quantityDescription,
      quantity,
      isInStockAndAvailable: this.stockOf(v) >= quantity,
      mrp: price.mrp,
      discountedFinalPrice: price.offerPrice,
      maxQuantity: v.maxQuantity,
    };
  }

  private bill() {
    const items = this.state.cartRows().map((r) => this.item(r.spinId, r.quantity));
    const itemTotal = round2(items.reduce((sum, i) => sum + i.discountedFinalPrice * i.quantity, 0));
    const delivery = items.length && itemTotal < FREE_DELIVERY_FROM_INR ? DELIVERY_FEE_INR : 0;
    return { items, itemTotal, delivery, total: round2(itemTotal + delivery) };
  }

  getCart() {
    const { items, itemTotal, delivery, total } = this.bill();
    const saved = this.state.addresses();
    // The saved cart address may have been deleted since; fall back to the first one left.
    const addr = items.length ? (saved.find((a) => a.id === this.state.cartAddressId()) ?? saved[0]) : undefined;
    return {
      selectedAddress: addr?.id,
      selectedAddressDetails: addr && { id: addr.id, address: addr.addressLine, area: addr.area, name: addr.name, mobile: addr.phoneNumber, city: addr.city, category: addr.addressCategory },
      cartTotalAmount: money(total),
      items,
      billBreakdown: {
        lineItems: [{ label: 'Item total', value: money(itemTotal) }, { label: 'Delivery fee', value: money(delivery) }],
        toPay: { label: 'To pay', value: money(total) },
      },
      cartId: items.length ? 'cart_mock_01' : undefined,
      cartAbsent: items.length ? undefined : true,
      cartAbsentReason: items.length ? undefined : 'EMPTY',
      availablePaymentMethods: [PAYMENT_METHOD],
    };
  }

  /** Replaces the entire cart (as the real tool does), so repeating a call is safe. */
  updateCart({ selectedAddressId, items }: { selectedAddressId?: string; items: Array<{ spinId: string; skuId: string; quantity: number }> }) {
    const addressId = selectedAddressId ? this.address(selectedAddressId).id : this.getAddresses().resolution.defaultAddressId;
    if (!addressId) throw new ToolError('NOT_FOUND', 'no saved address');
    if (new Set(items.map((i) => i.spinId)).size !== items.length) throw new ToolError('INVALID_ARGS', 'each spinId may appear once');
    const removedOutOfStockItems: CartItem[] = [];
    const reducedQuantityItems: Array<{ spinId: string; itemName: string; requestedQuantity: number; cappedQuantity: number; reason: string }> = [];
    const keep: Array<{ spinId: string; quantity: number }> = [];
    for (const { spinId, skuId, quantity } of items) {
      const { variation: v } = this.known(spinId);
      if (v.skuId !== skuId) throw new ToolError('NOT_FOUND', `unknown skuId ${skuId} for ${spinId}`);
      if (quantity === 0) continue;
      const stock = this.stockOf(v);
      if (stock <= 0) {
        removedOutOfStockItems.push(this.item(spinId, quantity));
        continue;
      }
      const capped = Math.min(quantity, stock, v.maxQuantity ?? DEFAULT_MAX_QUANTITY);
      if (capped < quantity) {
        reducedQuantityItems.push({ spinId, itemName: v.displayName, requestedQuantity: quantity, cappedQuantity: capped, reason: stock < quantity ? 'LIMITED_STOCK' : 'MAX_QUANTITY' });
      }
      keep.push({ spinId, quantity: capped });
    }
    this.state.replaceCart(keep, addressId);
    return { ...this.getCart(), removedOutOfStockItems, reducedQuantityItems };
  }

  clearCart() {
    this.state.clearCart();
    return { verified: true };
  }

  // ---- payment and orders ----------------------------------------------------
  getPaymentOptions() {
    const wallet = 'Swiggy Money (mock wallet)';
    return {
      swiggyMoney: { available: true, id: PAYMENT_METHOD, displayName: wallet },
      cod: { available: false, id: 'COD', displayName: 'Cash on delivery' },
      agenticPaymentEligible: true,
      allMethods: [{ id: PAYMENT_METHOD, groupName: 'SWIGGYPAY', displayName: wallet }],
      paymentAmount: money(this.bill().total),
      placeOrderToolName: 'checkout',
    };
  }

  checkout({ addressId, paymentMethod = PAYMENT_METHOD }: { addressId: string; paymentMethod?: string }) {
    const addr = this.address(addressId);
    if (paymentMethod !== PAYMENT_METHOD) throw new ToolError('INVALID_ARGS', `only ${PAYMENT_METHOD} is enabled in the mock store`);
    const { items, itemTotal, total } = this.bill();
    if (!items.length) throw new ToolError('INVALID_ARGS', 'cart is empty');
    if (itemTotal < MIN_ORDER_INR) throw new ToolError('INVALID_ARGS', `minimum order not met (items under ₹${MIN_ORDER_INR})`);
    if (total > MAX_ORDER_INR) throw new ToolError('CAP_EXCEEDED', `order value above ₹${MAX_ORDER_INR}`);
    const gone = items.filter((i) => !i.isInStockAndAvailable);
    if (gone.length) throw new ToolError('OUT_OF_STOCK', `out of stock: ${gone.map((i) => i.itemName).join(', ')}`);
    const orderId = newId('im');
    this.state.tx(() => {
      for (const i of items) this.state.setStock(i.spinId, this.stockOf(this.known(i.spinId).variation) - i.quantity);
      this.state.insertOrder({ orderId, createdAt: new Date(this.now()).toISOString(), total, items });
      this.state.clearCart();
    });
    return { orderId, status: 'CONFIRMED', paymentMethod, cartTotal: total, addressId, deliveryAddress: addr.addressLine, deliveryLabel: addr.addressTag };
  }

  checkPaymentStatus({ paasId, orderId }: { paasId: string; orderId?: string }) {
    return { paasId, orderId, status: 'SUCCESS', terminal: true, isTerminalSuccess: true, isTerminalFailure: false, confirmed: true };
  }

  confirmOrder({ orderId, paasId }: { orderId: string; paasId?: string }) {
    this.order(orderId);
    return { orderId, paasId, orderStatus: 'CONFIRMED', result: 'success' };
  }

  getOrders({ count = 10 }: { count?: number }) {
    const orders = this.state.recentOrders(Math.min(20, count)).map((o) => ({
      orderId: o.orderId, status: 'CONFIRMED', createdAt: o.createdAt, updatedAt: o.createdAt,
      itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0), totalAmount: o.total,
      paymentMethod: PAYMENT_METHOD, orderType: 'INSTAMART', isActive: true, currentStatus: 'CONFIRMED', historyStatus: 'CONFIRMED',
      storeName: this.catalog.store, items: o.items.map((i) => ({ name: i.itemName, quantity: i.quantity, itemId: i.spinId })),
    }));
    return { orders, hasMore: false };
  }

  trackOrder({ orderId }: { orderId: string }) {
    const o = this.order(orderId);
    const minutes = Math.max(0, Math.ceil((Date.parse(o.createdAt) + DELIVERY_MS - this.now()) / 60_000));
    return {
      orderId, orderTitle: 'Instamart order', orderSubtitle: `${o.items.length} items`,
      status: { statusMessage: minutes ? 'Packing your order' : 'Delivered', etaMinutes: minutes, etaText: minutes ? `${minutes} mins` : 'Delivered' },
      items: o.items.map((i) => ({ name: i.itemName, quantity: i.quantity, price: money(i.discountedFinalPrice * i.quantity) })),
      itemCount: o.items.length, placedAt: o.createdAt, pollingIntervalSeconds: 30,
      // Also at the top level, where it survives the gateway reading `status` as one string.
      etaMinutes: minutes,
    };
  }

  getDeliveryStatus({ orderId }: { orderId: string }) {
    const deliveryBy = Date.parse(this.order(orderId).createdAt) + DELIVERY_MS;
    const now = this.now();
    return { orderId, deliveryBy, serverNow: now, delivered: now > deliveryBy, pollIntervalSec: 30 };
  }

  reportError({ tool, errorMessage }: { tool: string; errorMessage: string }) {
    return { reportLink: `mailto:support@example.invalid?subject=${encodeURIComponent(tool)}`, supportEmail: 'support@example.invalid', summary: errorMessage.slice(0, 200) };
  }
}
