import { PageLoader } from "@/components/layout/page-loader";

// Full-screen loader while the site (or a top-level route like login) first loads.
export default function Loading() {
  return <PageLoader fullScreen />;
}
