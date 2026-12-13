import { redirect } from "next/navigation";

/** Packs live as a tab of the catalogue; /packs is a friendly entry point. */
export default function PacksIndex() {
  redirect("/products?view=packs");
}
