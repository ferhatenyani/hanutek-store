import { test, expect, ready, apiAs, contextAs } from "./fixtures";

/**
 * M6 pages: Publicité, Rentabilité, Intelligence, Intégrations.
 * No Meta / ZR credentials exist in e2e: the pages must say so plainly instead
 * of showing invented numbers, and the safety notices must always be visible.
 */

test.describe("croissance", () => {
  test("Publicité Meta: état vide explicite, période et libellés « attribué par Meta »", async ({ page }) => {
    await page.goto("/admin/marketing");
    await ready(page);
    await expect(page.getByRole("heading", { name: "Publicité Meta" })).toBeVisible();
    await expect(page.getByText("Aucun compte publicitaire enregistré")).toBeVisible();
    await expect(page.getByText("Attribué par Meta").first()).toBeVisible();
  });

  test("Rentabilité: l’argent est séparé et le bénéfice net n’apparaît que sur demande", async ({ page }) => {
    await page.goto("/admin/finance");
    await ready(page);
    await expect(page.getByRole("heading", { name: "Rentabilité" })).toBeVisible();
    await expect(page.getByText("Chiffre d’affaires livré").first()).toBeVisible();
    await expect(page.getByText("En attente de versement").first()).toBeVisible();
    await expect(page.getByText("Le bénéfice net n’est calculé que sur demande")).toBeVisible();
    await page.getByRole("tab", { name: "Bénéfice net" }).click();
    await expect(page.getByRole("button", { name: "Calculer le bénéfice net" })).toBeVisible();
    await page.getByRole("tab", { name: "Versements du transporteur" }).click();
    await expect(page.getByText("Livrée ≠ versée")).toBeVisible();
  });

  test("Intelligence: aucune analyse sans données, automatisation en simulation seulement", async ({ page }) => {
    await page.goto("/admin/intelligence");
    await ready(page);
    await expect(page.getByText("Aucune IA, aucune action automatique sur Meta.")).toBeVisible();
    await page.getByRole("tab", { name: "Automatisation (simulation)" }).click();
    await expect(page.getByText("L’exécution est désactivée dans cette version.")).toBeVisible();
    const sw = await apiAs(page, "GET", "/admin/intelligence/automation");
    expect(sw.json.executionEnabled).toBe(false);
    await expect(page.getByRole("switch", { name: /Interrupteur général/ })).not.toBeChecked();
  });

  test("Intégrations: identifiants ZR non configurés, jamais réaffichés", async ({ page }) => {
    await page.goto("/admin/integrations");
    await ready(page);
    await expect(page.getByText("Identifiants ZR Express non configurés")).toBeVisible();
    await expect(page.getByRole("button", { name: "Tester la connexion" })).toBeDisabled();
    await page.getByRole("tab", { name: "Comptes publicitaires et change" }).click();
    await expect(page.getByText("aucun taux n’est récupéré automatiquement")).toBeVisible();
  });

  test("le personnel ne voit pas ces pages", async ({ browser }) => {
    const ctx = await contextAs(browser, "staff");
    const page = await ctx.newPage();
    await page.goto("/admin");
    await ready(page);
    for (const label of ["Publicité Meta", "Rentabilité", "Intelligence", "Intégrations"]) {
      await expect(page.getByRole("link", { name: label, exact: true })).toHaveCount(0);
    }
    expect((await apiAs(page, "GET", "/admin/finance/summary?from=2026-01-01&to=2026-01-31")).status).toBe(403);
    await ctx.close();
  });

  test("données renseignées: compte, taux, versement, bénéfice net et analyse s’affichent et restent figés", async ({ page }) => {
    await page.goto("/admin/finance");
    await ready(page);
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const acc = await apiAs(page, "POST", "/admin/finance/ad-accounts", { metaAccountId: "act_9988776655", name: "Compte test e2e" });
    expect(acc.status).toBe(201);
    const id = (acc.json.account as { id: string }).id;
    expect((await apiAs(page, "POST", `/admin/finance/ad-accounts/${id}/currency`, { currency: "USD", effectiveFrom: day(-60) })).status).toBeLessThan(300);
    expect((await apiAs(page, "POST", `/admin/finance/ad-accounts/${id}/fx-rates`, { currency: "USD", rateDzd: "250,5", effectiveFrom: day(-60) })).status).toBe(201);
    expect((await apiAs(page, "POST", "/admin/finance/transfers", { transferDate: day(-1), amount: 12000, method: "cash", kind: "regular", externalRef: "E2E-REF-1" })).status).toBe(201);
    const run = await apiAs(page, "POST", "/admin/finance/profit-runs", { from: day(-30), to: day(0) });
    expect(run.status).toBe(201);
    const runId = (run.json.run as { id: string }).id;
    const intel = await apiAs(page, "POST", "/admin/intelligence/runs", { from: day(-14), to: day(0) });
    expect(intel.status).toBe(201);

    // integrations: the account and its rate are listed (history kept, rate shown in French)
    await page.goto("/admin/integrations");
    await ready(page);
    await page.getByRole("tab", { name: "Comptes publicitaires et change" }).click();
    await page.getByRole("table", { name: "Comptes publicitaires" }).getByText("Compte test e2e").click();
    await expect(page.getByText(/1 USD = 250,5 DA/)).toBeVisible();
    await page.keyboard.press("Escape");

    // finance: the transfer is listed with its unallocated remainder; net profit run opens with its trace
    await page.goto("/admin/finance");
    await ready(page);
    await page.getByRole("tab", { name: "Versements du transporteur" }).click();
    await expect(page.getByText("E2E-REF-1").first()).toBeVisible();
    await page.getByRole("tab", { name: "Bénéfice net" }).click();
    await page.getByRole("row").filter({ hasText: "finance-" }).first().click();
    await expect(page.getByRole("dialog").getByText("Trace du calcul")).toBeVisible();
    await page.getByRole("button", { name: "Vérifier la reproductibilité" }).click();
    await expect(page.getByText("Résultat identique")).toBeVisible();
    await page.keyboard.press("Escape");
    expect((await apiAs(page, "POST", `/admin/finance/profit-runs/${runId}/verify`)).json.reproducible).toBe(true);

    // intelligence: the run is shown, with the data-first message instead of a verdict
    await page.goto("/admin/intelligence");
    await ready(page);
    await expect(page.getByText("Recommandations").first()).toBeVisible();
    await page.getByRole("button", { name: "Vérifier" }).click();
    await expect(page.getByText("Résultat identique")).toBeVisible();
  });
});
