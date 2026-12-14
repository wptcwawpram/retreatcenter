// Inventory import from "WAWPRAM DANIEL'S RETREAT Center INVENTORY" (Dec 2026)
// Appliances & gadgets only. node import.mjs [--apply]
import fs from "fs";
const APPLY = process.argv.includes("--apply");
const env = Object.fromEntries(fs.readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l.includes("=")&&!l.startsWith("#")).map(l=>{const i=l.indexOf("=");return [l.slice(0,i).trim(), l.slice(i+1).trim().replace(/^"|"$/g,"")]}));
const URL = env.NEXT_PUBLIC_SUPABASE_URL + "/rest/v1"; const K = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json", Prefer: "return=representation", "x-actor-source": "import" };
const NOTE = "Not in use (centre inventory list, Dec 2026)";
const BY = "Inventory import (Dec 2026 list)";

// [name, location, category, owned, notInUse, note?]
const ADD = [
  // Office
  ["Photocopier", "Administration", "Electronics", 1, 0],
  ["Scanner", "Administration", "Electronics", 1, 0],
  ["Combining (Binding) Machine", "Administration", "Office", 1, 0],
  ["Lamination Machine", "Administration", "Office", 1, 0],
  // CEO's Office
  ["Air Condition", "CEO's Office", "Appliances", 3, 0],
  ["Fridge (Small)", "CEO's Office", "Appliances", 1, 0],
  ["Water Dispenser", "CEO's Office", "Appliances", 1, 0],
  ["Ceiling Fan", "CEO's Office", "Electronics", 1, 0],
  ["Standing Fan", "CEO's Office", "Electronics", 1, 0],
  ["Printer (Small)", "CEO's Office", "Electronics", 1, 0],
  // Kitchen & Dining
  ["Freezer (Big)", "Dining", "Appliances", 1, 0],
  ["Freezer (Small)", "Dining", "Appliances", 1, 0],
  ["Stove (Double)", "Dining", "Appliances", 1, 0],
  ["Stove (Single)", "Dining", "Appliances", 2, 0],
  ["4 Burner with Grill", "Dining", "Appliances", 1, 0],
  ["Fufu Machine", "Dining", "Appliances", 1, 0],
  ["Fufu Pounding Machine", "Dining", "Appliances", 1, 0],
  ["Electric Fufu Machine", "Dining", "Appliances", 1, 0],
  ["Gas Cylinder (Big)", "Dining", "Kitchen", 2, 0],
  ["Gas Cylinder (Small)", "Dining", "Kitchen", 1, 0],
  ["Kitchen Scale", "Dining", "Kitchen", 1, 0],
  // Suites (Faith Block)
  ["Air Condition Suites 1 and 2", "Faith Block", "Appliances", 2, 0],
  ["Water Heater Suites 1 and 2", "Faith Block", "Appliances", 2, 0],
  // Laundry
  ["Iron", "Public Washroom & Laundry", "Appliances", 2, 0],
  // Halls
  ["Ceiling Fan", "Common Room", "Electronics", 2, 0],
  ["Ceiling Fan", "Faith Hall", "Electronics", 2, 0],
  ["Ceiling Fan", "Pavilion", "Electronics", 6, 0],
  // Sound / instruments
  ["APM Rack", "Faith Hall", "Electronics", 1, 0],
  ["Mid Speakers", "Faith Hall", "Electronics", 2, 0],
  ["Bass Speakers", "Faith Hall", "Electronics", 2, 0],
  ["Amplifier", "Faith Hall", "Electronics", 2, 0],
  ["Stage Monitor Speakers", "Faith Hall", "Electronics", 2, 0],
  ["Mixer", "Faith Hall", "Electronics", 2, 0],
  ["Bass Combo", "Faith Hall", "Electronics", 1, 0],
  ["Snake Cord", "Faith Hall", "Electronics", 1, 0],
  ["Mic Stands", "Faith Hall", "Electronics", 2, 0],
  ["Bluetooth Speaker", "Faith Hall", "Electronics", 2, 0],
  ["Stabilizer", "Faith Hall", "Electronics", 1, 0],
  // Grounds & tools
  ["Mower", "Grounds & Tools", "Maintenance", 3, 1],
  ["Hedge Trimmer (Electric)", "Grounds & Tools", "Maintenance", 1, 0],
  ["Hedge Trimmer (Manual)", "Grounds & Tools", "Maintenance", 1, 0],
  ["Water Pump", "Grounds & Tools", "Maintenance", 3, 0],
  ["Poly Tank", "Grounds & Tools", "Maintenance", 5, 1],
  ["Oven", "Grounds & Tools", "Appliances", 1, 0],
  ["Street Lights", "Grounds & Tools", "Electronics", 8, 0],
  ["Motorized Sprayer", "Grounds & Tools", "Maintenance", 1, 0],
  ["Knapsack Sprayer", "Grounds & Tools", "Maintenance", 1, 0],
  ["Sign Post", "Grounds & Tools", "Other", 4, 4, "Not in use / not put up (centre inventory list, Dec 2026)"],
];

// Existing records to correct: [name, location, owned, notInUse]
const UPDATE = [
  ["Washing Machine", "Public Washroom & Laundry", 4, 3],
  ["Dryer", "Public Washroom & Laundry", 1, 1],
  ["Soap Making Machine", "Public Washroom & Laundry", 1, 1],
  ["generator", "Workers Quarters", 2, 1],
  ["Monitor", "Administration", 2, 1],
  ["System unit", "Administration", 2, 0],
  ["Keyboard", "Administration", 2, 0],
];

const norm = (s) => s.trim().toLowerCase();
const r = await fetch(`${URL}/inventory_items?select=*`, { headers: H }); const items = await r.json();
const find = (n, loc) => items.find((i) => norm(i.name) === norm(n) && i.location === loc);

const plan = [];
for (const [name, loc, owned, bad] of UPDATE) {
  const it = find(name, loc);
  if (!it) { plan.push(`SKIP update (not found): ${name} @ ${loc}`); continue; }
  const addFaulty = Math.max(0, bad - (it.qty_faulty || 0) - (it.qty_repair || 0));
  plan.push(`UPDATE ${it.name} @ ${loc}: owned ${it.quantity} -> ${owned}, faulty ${it.qty_faulty} -> ${(it.qty_faulty||0)+addFaulty}`);
  if (APPLY) {
    const u = await fetch(`${URL}/inventory_items?id=eq.${it.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ quantity: owned, qty_faulty: (it.qty_faulty||0) + addFaulty }) });
    if (!u.ok) throw new Error(`update ${name}: ${await u.text()}`);
    if (addFaulty > 0) {
      const l = await fetch(`${URL}/inventory_condition_log`, { method: "POST", headers: H, body: JSON.stringify({ item_id: it.id, action: "FAULT", qty: addFaulty, from_state: "working", note: NOTE, by_name: BY }) });
      if (!l.ok) throw new Error(`log ${name}: ${await l.text()}`);
    }
  }
}
for (const [name, loc, cat, owned, bad, note] of ADD) {
  if (find(name, loc)) { plan.push(`SKIP add (already there): ${name} @ ${loc}`); continue; }
  plan.push(`ADD ${name} @ ${loc} [${cat}] owned ${owned}${bad ? `, ${bad} not in use` : ""}`);
  if (APPLY) {
    const a = await fetch(`${URL}/inventory_items`, { method: "POST", headers: H, body: JSON.stringify({ name, location: loc, category: cat, quantity: owned, min_quantity: 0, unit: "pieces", cost_per_unit: 0, qty_faulty: bad }) });
    if (!a.ok) throw new Error(`add ${name}: ${await a.text()}`);
    const [row] = await a.json();
    if (bad > 0) {
      const l = await fetch(`${URL}/inventory_condition_log`, { method: "POST", headers: H, body: JSON.stringify({ item_id: row.id, action: "FAULT", qty: bad, from_state: "working", note: note || NOTE, by_name: BY }) });
      if (!l.ok) throw new Error(`log ${name}: ${await l.text()}`);
    }
  }
}
console.log((APPLY ? "APPLIED\n" : "DRY RUN\n") + plan.join("\n"));
