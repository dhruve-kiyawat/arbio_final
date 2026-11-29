import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { Logo } from "../components/ui";
import { useData, dateLong } from "../lib/api";

export default function GuestPicker() {
  const { data } = useData<any[]>("/api/demo-guests");
  return (
    <div className="g-page">
      <div className="g-bar"><Link to="/"><Logo /></Link><span className="label">Demo · guest view</span></div>
      <div className="g-shell">
        <span className="eyebrow">Guest reservation pages</span>
        <h1 className="h1 mt-16">Who are you today?</h1>
        <p className="ink2 mt-16" style={{ maxWidth: 640 }}>Each link opens the reservation page a guest gets from Arbio, with the agent behind "Get help". Guests with an open case are first.</p>
        <div className="mt-40" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(300px,1fr))", gap: 12 }}>
          {(data || []).map((g) => (
            <Link key={g.id} to={`/guest/${g.id}`} className="card card-pad row between" style={{ alignItems: "flex-start" }}>
              <div className="col gap-4">
                <span className="h3">{g.name}</span>
                <span className="small ink2">{g.unit}</span>
                <span className="label mt-8">{dateLong(g.arrival)} → {dateLong(g.departure)} · {String(g.lang || "").toUpperCase()}</span>
              </div>
              <div className="col" style={{ alignItems: "flex-end" }}>
                {g.inHouse ? <span className="chip chip-brand">in house</span> : g.past ? <span className="chip">past stay</span> : <span className="chip">arriving</span>}
                {g.openCases > 0 && <span className="chip chip-red">{g.openCases} open</span>}
                <ArrowRight size={16} className="muted" style={{ marginTop: 8 }} />
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
