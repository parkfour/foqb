import type { NextConfig } from "next";
import packageJson from "./package.json";
import { resolveGitSha } from "./lib/version/git-sha";

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (see Dockerfile); Vercel
  // builds leave this unset.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Room for an invoice PDF sent by the email-invoices plugin.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // Read from disk on request; ship them with the server: the changelog, and
  // the fonts of the PDFs the API makes (lib/pdf/invoice-pdf.ts).
  outputFileTracingIncludes: {
    "/changelog": ["./CHANGELOG.md"],
    "/api/v1/**": ["./node_modules/pdfjs-dist/standard_fonts/LiberationSans-{Regular,Bold}.ttf"],
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: packageJson.version,
    NEXT_PUBLIC_GIT_SHA: resolveGitSha(),
  },
};

export default nextConfig;
