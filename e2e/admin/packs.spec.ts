import type { Page } from "@playwright/test";
import { expect, ready, test, toast } from "./fixtures";

const packRows = (page: Page) => page.getByRole("table", { name: "Packs" }).locator("tbody tr[data-row]");
const stamp = () => Date.now().toString(36);

test.describe("packs", () => {
  test("list shows seeded packs with savings and availability", async ({ page }) => {
    await page.goto("/admin/packs");
    await ready(page);
    await expect(packRows(page).first()).toBeVisible();
    await page.getByRole("searchbox", { name: "Rechercher des packs" }).fill("Sécurité Route");
    await expect(packRows(page)).toHaveCount(1);
    await expect(packRows(page).first()).toContainText("−");
  });

  test("create: validation, components, live pricing summary, then save and publish", async ({ page }) => {
    const id = stamp();
    await page.goto("/admin/packs/new");
    await ready(page);
    await page.getByRole("button", { name: "Créer le pack" }).click();
    await expect(toast(page, "Vérifiez les champs en surbrillance")).toBeVisible();
    await expect(page.getByText("Le titre est obligatoire")).toBeVisible();

    await page.getByLabel("Titre", { exact: true }).fill(`Pack E2E ${id}`);
    await expect(page.getByLabel("Identifiant d’URL")).toHaveValue(`pack-e2e-${id}`);

    // add two components from the catalogue search
    const picker = page.getByLabel("Rechercher un produit à ajouter");
    await picker.fill("JUMPCORE");
    await page.getByRole("button", { name: "Ajouter", exact: true }).first().click();
    await picker.fill("GRIPDASH");
    await page.getByRole("button", { name: "Ajouter", exact: true }).first().click();
    await expect(page.getByTestId("pack-items").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("pack-availability")).toContainText("réalisable");

    // priced above the parts → warning; below → savings
    await page.getByLabel("Prix du pack (DA)").fill("999999");
    await expect(page.getByText("Le pack coûte plus cher que les produits séparés.")).toBeVisible();
    await page.getByLabel("Prix du pack (DA)").fill("5000");
    await expect(page.getByTestId("pack-summary")).toContainText("%");

    await page.getByRole("combobox", { name: "Statut du pack" }).click();
    await page.getByRole("option", { name: /Actif/ }).click();
    await page.getByRole("button", { name: "Créer le pack" }).click();
    await expect(toast(page, "Pack créé")).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/packs\/[0-9a-f-]{36}$/);

    // live on the storefront
    const res = await page.request.get(`/api/v1/packs?q=${encodeURIComponent(`Pack E2E ${id}`)}`);
    expect((await res.json()).total).toBe(1);

    // archive from the editor menu
    await page.getByRole("button", { name: "Plus d’actions" }).click();
    await page.getByRole("menuitem", { name: "Archiver le pack" }).click();
    await page.getByRole("button", { name: "Archiver", exact: true }).click();
    await expect(toast(page, "Pack archivé")).toBeVisible();
    expect((await (await page.request.get(`/api/v1/packs?q=${encodeURIComponent(`Pack E2E ${id}`)}`)).json()).total).toBe(0);
  });
});
