import type { Metadata, Viewport } from "next"
import type { ReactNode } from "react"
import "../../admin/workbench.css"

// 后勤采购页（老板 2026-12-24，components/stock/BuyList.tsx）。私人链接，不收录；
// 站点头尾和追踪脚本由 HideOnAdmin 按 /tools/ 挡掉。
export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "采购",
  robots: { index: false, follow: false, noarchive: true },
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" }

export default function ToolsBuyLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{`header:not(.wb header), footer, #social-proof-toast { display: none !important; } body { background: #f3f2f2; }`}</style>
      {children}
    </>
  )
}
