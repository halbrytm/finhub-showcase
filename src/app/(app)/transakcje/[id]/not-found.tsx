import { NotFoundContent } from "@/components/not-found-content";

// `notFound()` from the details page lands here, inside `(app)`'s layout, which already draws the
// app shell: the root not-found page would draw a second one.
export default function NotFound() {
  return <NotFoundContent />;
}
