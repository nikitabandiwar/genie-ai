import type { OrderStatus } from "@twiggy/contracts";

export const LIFECYCLE_STEPS: { status: OrderStatus; label: string; icon: string }[] = [
  { status: "PLACED", label: "Placed", icon: "🧾" },
  { status: "ACCEPTED", label: "Accepted", icon: "👍" },
  { status: "PREPARING", label: "Cooking", icon: "🍳" },
  { status: "OUT_FOR_DELIVERY", label: "On the way", icon: "🛵" },
  { status: "DELIVERED", label: "Delivered", icon: "🎉" },
];
