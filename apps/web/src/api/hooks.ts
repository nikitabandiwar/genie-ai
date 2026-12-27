import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Cart,
  City,
  Menu,
  Offer,
  Order,
  OrderPreview,
  Profile,
  ProfileUpdate,
  RestaurantSummary,
} from "@twiggy/contracts";
import { api, ApiRequestError } from "./client";

export const keys = {
  me: ["me"] as const,
  meta: ["meta"] as const,
  cart: ["cart"] as const,
  orders: ["orders"] as const,
  order: (id: string) => ["order", id] as const,
  restaurants: (p: object) => ["restaurants", p] as const,
  menu: (id: string, signedIn: boolean) => ["menu", id, signedIn] as const,
  tokens: ["tokens"] as const,
  usual: ["usual"] as const,
};

export function useMeta() {
  return useQuery({
    queryKey: keys.meta,
    queryFn: () => api<{ cities: City[]; genie: boolean; welcomeOffer: Offer }>("/api/meta"),
    staleTime: Infinity,
  });
}

/** The signed-in profile, or null for guests. */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      try {
        return (await api<{ profile: Profile }>("/api/me")).profile;
      } catch (e) {
        if (e instanceof ApiRequestError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

export function useRestaurants(params: Record<string, string | number | boolean | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "" && v !== false) qs.set(k, String(v));
  return useQuery({
    queryKey: keys.restaurants(params),
    queryFn: () => api<{ city: City; cuisines: string[]; restaurants: RestaurantSummary[] }>(`/api/restaurants?${qs}`),
    placeholderData: (prev) => prev,
  });
}

export function useMenu(id: string, signedIn: boolean, city?: City) {
  return useQuery({
    queryKey: keys.menu(id, signedIn),
    queryFn: () => api<Menu>(`/api/restaurants/${id}${city && !signedIn ? `?city=${city}` : ""}`),
  });
}

export function useCart(enabled: boolean) {
  return useQuery({
    queryKey: keys.cart,
    queryFn: async () => (await api<{ cart: Cart }>("/api/cart")).cart,
    enabled,
  });
}

export function useCartMutations() {
  const qc = useQueryClient();
  const set = (cart: Cart) => qc.setQueryData(keys.cart, cart);
  return {
    add: useMutation({
      mutationFn: (v: { dish_id: string; quantity?: number; replace_cart?: boolean }) =>
        api<{ cart: Cart }>("/api/cart/items", { body: { quantity: 1, ...v } }),
      onSuccess: (d) => set(d.cart),
    }),
    update: useMutation({
      mutationFn: (v: { dish_id: string; quantity: number }) =>
        api<{ cart: Cart }>("/api/cart/items", { method: "PATCH", body: v }),
      onSuccess: (d) => set(d.cart),
    }),
    clear: useMutation({
      mutationFn: () => api<{ cart: Cart }>("/api/cart", { method: "DELETE" }),
      onSuccess: (d) => set(d.cart),
    }),
  };
}

export function usePreview() {
  return useMutation({
    mutationFn: (ack: boolean) =>
      api<{ preview: OrderPreview }>("/api/checkout/preview", { body: { acknowledge_high_value: ack } }),
  });
}

export function usePlaceOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { confirmation_id: string; idempotency_key: string }) =>
      api<{ order: Order }>("/api/orders", { body: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.cart });
      void qc.invalidateQueries({ queryKey: keys.orders });
    },
  });
}

export function useOrders(enabled: boolean) {
  return useQuery({
    queryKey: keys.orders,
    queryFn: async () => (await api<{ orders: Order[] }>("/api/orders")).orders,
    enabled,
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: keys.order(id),
    queryFn: async () => (await api<{ order: Order }>(`/api/orders/${id}`)).order,
  });
}

export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: ProfileUpdate) => api<{ profile: Profile }>("/api/me", { method: "PATCH", body: patch }),
    onSuccess: (d) => {
      qc.setQueryData(keys.me, d.profile);
      void qc.invalidateQueries({ queryKey: ["restaurants"] });
      void qc.invalidateQueries({ queryKey: ["menu"] });
      void qc.invalidateQueries({ queryKey: keys.cart });
    },
  });
}
