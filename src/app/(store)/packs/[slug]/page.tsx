import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cachedPack, cachedRelatedPacks } from "@/server/queries";
import { PackDetail } from "./detail";

export const revalidate = 300;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps<"/packs/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const pack = await cachedPack(slug);
  if (!pack) return {};
  return {
    title: pack.title.fr,
    description: pack.description.fr,
    openGraph: { title: pack.title.fr, description: pack.description.fr, images: [{ url: pack.image }] },
  };
}

export default async function PackPage({ params }: PageProps<"/packs/[slug]">) {
  const { slug } = await params;
  const pack = await cachedPack(slug);
  if (!pack) notFound();
  const related = await cachedRelatedPacks(pack.id);
  return <PackDetail pack={pack} related={related} />;
}
