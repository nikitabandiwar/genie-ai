import { expect, test, type Page } from "@playwright/test";

const shots = process.env.E2E_SHOTS;
const snap = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: false });
};

test("guest browses, signs up, sets preferences, orders and tracks", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /your wish/i })).toBeVisible();
  await expect(page.getByText("Offers for you")).toBeVisible();
  await snap(page, "01-home");

  // Guests must sign in before adding to cart.
  await page.goto("/restaurant/R001");
  await expect(page.getByRole("heading", { name: "Chaat Hub 1" })).toBeVisible();
  await page.getByRole("button", { name: /^Add / }).first().click();
  await expect(page).toHaveURL(/\/login\?next=/);

  await page.getByRole("link", { name: "Create an account" }).click();
  const email = `e2e${Date.now()}@example.com`;
  await page.getByLabel("Name").fill("Priya Sharma");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-9");
  await page.getByRole("button", { name: "Create account" }).click();
  // A new customer goes back to where they were (the menu they were adding from), not to onboarding.
  await expect(page).toHaveURL(/\/restaurant\/R001$/);
  await expect(page.getByRole("heading", { name: "Chaat Hub 1" })).toBeVisible();

  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Account & preferences" })).toBeVisible();

  await page.getByRole("button", { name: "Vegetarian", exact: true }).click();
  await page.getByRole("button", { name: "Peanuts", exact: true }).click();
  await page.getByLabel("Address").fill("14, 4th Cross, Indiranagar");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved ✓")).toBeVisible();
  await snap(page, "02-account");

  // The menu now hides non-veg and peanut dishes.
  await page.goto("/restaurant/R001");
  await expect(page.getByText(/hidden because they don't fit/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Chettinad Chicken" })).toHaveCount(0);
  await page
    .getByRole("button", { name: /^Add Mysore Masala Dosa/ })
    .first()
    .click();
  await expect(page.getByRole("link", { name: /View cart/ })).toBeVisible();
  await snap(page, "03-menu");

  await page.getByRole("link", { name: /View cart/ }).click();
  await expect(page.getByText("Bill details")).toBeVisible();
  await expect(page.getByText(/Offer WELCOME40/)).toBeVisible();
  await page.getByRole("button", { name: /Review order/ }).click();
  await expect(page.getByText("Confirm your order")).toBeVisible();
  await snap(page, "04-checkout");
  await page.getByRole("button", { name: "Place order" }).click();

  await expect(page).toHaveURL(/\/orders\/TW-/);
  await expect(page.getByRole("heading", { name: /Order placed|Restaurant accepted|Being prepared/ })).toBeVisible();
  await snap(page, "05-tracking");
  await page.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByRole("heading", { name: "Cancelled" })).toBeVisible();
});

test("signing up from nowhere in particular opens onboarding, and saving goes home", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Arjun Rao");
  await page.getByLabel("Email").fill(`e2e-welcome${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("correct-horse-9");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/account\?welcome=1$/);
  await expect(page.getByRole("heading", { name: "Account & preferences" })).toBeVisible();
  await expect(page.getByText(/Welcome to Twiggy!/)).toBeVisible();

  await page.getByRole("button", { name: "Vegetarian", exact: true }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: /your wish/i })).toBeVisible();
});

test("Genie panel opens from the launcher", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Ask Genie" }).last().click();
  await expect(page.getByRole("dialog", { name: "Genie assistant" })).toBeVisible();
  await page.waitForTimeout(1500);
  await snap(page, "06-genie");
});
