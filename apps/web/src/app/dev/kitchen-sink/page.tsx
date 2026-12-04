import { notFound } from "next/navigation";
import { KitchenSinkClient } from "./kitchen-sink-client";

export default function KitchenSinkPage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return <KitchenSinkClient />;
}
