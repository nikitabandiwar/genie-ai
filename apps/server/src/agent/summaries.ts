/** Human-readable lines for the visible tool trace (G1). Plain language, no ids. */
export function toolStartedSummary(name: string, a: Record<string, unknown>): string {
  switch (name) {
    case "search_restaurants": {
      const bits: string[] = [];
      if (a.query) bits.push(`"${String(a.query).slice(0, 30)}"`);
      if (a.cuisine) bits.push(String(a.cuisine));
      if (typeof a.spice_min === "number" && a.spice_min >= 3) bits.push("spicy");
      if (typeof a.spice_max === "number" && a.spice_max <= 1) bits.push("mild");
      if (a.veg_only) bits.push("veg");
      if (a.max_price) bits.push(`under ₹${a.max_price}`);
      if (a.max_eta_minutes) bits.push(`within ${a.max_eta_minutes} min`);
      return `Searching restaurants${bits.length ? `: ${bits.join(", ")}` : ""}`;
    }
    case "get_menu":
      return "Reading the menu";
    case "add_to_cart":
      return `Adding ${a.quantity ?? 1} to your cart`;
    case "update_cart_item":
      return Number(a.quantity) === 0 ? "Removing an item" : `Changing quantity to ${a.quantity}`;
    case "remove_from_cart":
      return "Removing an item";
    case "clear_cart":
      return "Emptying the cart";
    case "view_cart":
      return "Checking your cart";
    case "preview_order":
      return "Preparing your order preview";
    case "track_order":
      return "Checking your order";
    case "list_orders":
      return "Looking up your orders";
    case "cancel_order":
      return "Cancelling the order";
    case "get_usual":
      return "Finding your usual";
    case "get_profile":
      return "Checking your preferences";
    default:
      return name.replace(/_/g, " ");
  }
}

export function toolFinishedSummary(name: string, ok: boolean, d: Record<string, unknown>): string {
  if (!ok) {
    const err = d.error as { code?: string; message?: string } | undefined;
    return err?.message ? err.message.slice(0, 140) : "That didn't work";
  }
  switch (name) {
    case "search_restaurants": {
      const n = Number(d.count ?? 0);
      return n ? `Found ${n} restaurant${n === 1 ? "" : "s"} that fit` : "No restaurants fit all of that";
    }
    case "get_menu": {
      const r = d.restaurant as { name?: string } | undefined;
      const n = (d.dishes as unknown[] | undefined)?.length ?? 0;
      const hidden = Number(d.hiddenUnsafe ?? 0);
      return `${r?.name ?? "Menu"}: ${n} dishes for you${hidden ? `, ${hidden} hidden for your diet or allergies` : ""}`;
    }
    case "add_to_cart":
    case "update_cart_item":
    case "remove_from_cart":
    case "clear_cart":
    case "view_cart": {
      const c = d.cart as { itemCount?: number; price?: { total?: number } } | undefined;
      return c?.itemCount
        ? `Cart: ${c.itemCount} item${c.itemCount === 1 ? "" : "s"}, ₹${c.price?.total}`
        : "Cart is empty";
    }
    case "preview_order": {
      const c = d.cart as { price?: { total?: number } } | undefined;
      return `Preview ready: ₹${c?.price?.total}`;
    }
    case "track_order":
    case "cancel_order": {
      const o = d.order as { status?: string } | undefined;
      return `Status: ${String(o?.status ?? "")
        .replace(/_/g, " ")
        .toLowerCase()}`;
    }
    case "get_usual":
      return d.usual ? "Found your usual" : "No order history yet";
    default:
      return "Done";
  }
}
