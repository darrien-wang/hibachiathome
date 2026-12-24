import { Suspense } from "react"
import { BuyList } from "@/components/stock/BuyList"

// ?t= 在客户端读（useSearchParams），外面包一层 Suspense。
export default function BuyListPage() {
  return (
    <div className="wb" style={{ minHeight: "100vh" }}>
      <Suspense fallback={null}>
        <BuyList />
      </Suspense>
    </div>
  )
}
