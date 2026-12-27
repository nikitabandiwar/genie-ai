import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/plus-jakarta-sans";
import "./styles.css";
import { ApiRequestError } from "./api/client";
import { Layout } from "./components/Layout";
import { EmptyState } from "./components/ui";
import { SessionProvider } from "./lib/session";
import { AccountPage } from "./pages/Account";
import { AdminPage } from "./pages/Admin";
import { AuthPage } from "./pages/Auth";
import { CheckoutPage } from "./pages/Checkout";
import { ConnectAuthorizePage } from "./pages/ConnectAuthorize";
import { HomePage } from "./pages/Home";
import { OrdersPage, OrderTrackPage } from "./pages/Orders";
import { RestaurantPage } from "./pages/Restaurant";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => !(e instanceof ApiRequestError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SessionProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<HomePage />} />
              <Route path="restaurant/:id" element={<RestaurantPage />} />
              <Route path="checkout" element={<CheckoutPage />} />
              <Route path="orders" element={<OrdersPage />} />
              <Route path="orders/:id" element={<OrderTrackPage />} />
              <Route path="account" element={<AccountPage />} />
              <Route path="admin" element={<AdminPage />} />
              <Route path="login" element={<AuthPage mode="login" />} />
              <Route path="signup" element={<AuthPage mode="signup" />} />
              <Route path="connect/authorize" element={<ConnectAuthorizePage />} />
              <Route
                path="*"
                element={
                  <EmptyState
                    emoji="🧭"
                    title="Page not found"
                    action={
                      <Link to="/" className="btn-primary">
                        Go home
                      </Link>
                    }
                  />
                }
              />
            </Route>
          </Routes>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
