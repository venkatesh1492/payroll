/** Small line icons for the navigation (drawn for this app; 24-unit grid, stroke only). */
const P: Record<string, string> = {
  home: "M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1z",
  payroll: "M4 6h16v12H4zM4 10h16M8 14h3",
  people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 2.7-5 6-5s6 2 6 5M16 5.5a3 3 0 0 1 0 5.5M18 14.5c1.8.6 3 2.2 3 4.5",
  attendance: "M5 5h14v15H5zM5 9h14M9 3v4M15 3v4M9 14l2 2 4-4",
  leave: "M12 3v18M5 8c2-3 5-4 7-4s5 1 7 4M5 8c2 1 4.5 1.5 7 0 2.5 1.5 5 1 7 0",
  claims: "M7 3h10v18l-2.5-1.5L12 21l-2.5-1.5L7 21zM10 8h4M10 12h4",
  advances: "M4 7h16v10H4zM12 12m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 10v4M17 10v4",
  notice: "M5 4h14v12H9l-4 4zM9 9h6M9 12h4",
  tax: "M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h3",
  compliance: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4",
  exits: "M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v2M12 19v2M4.2 7l1.8 1M18 16l1.8 1M4.2 17l1.8-1M18 8l1.8-1M3 12h2M19 12h2",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2",
  audit: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
};
export default function Icon({ name }: { name: keyof typeof P | string }) {
  return <svg viewBox="0 0 24 24" fill="none" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[name] || P.home} /></svg>;
}
