import { useEffect, useRef, useState } from "react";
import { useNavigate, Link } from "@/lib/router-shim";
import { gsap } from "gsap";
import { z } from "zod";
import { passwordLogin } from "@/lib/account-access";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Activity,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
  ClipboardCheck,
  Search,
  CheckCircle2,
  ArrowRight,
} from "lucide-react";

const schema = z.object({
  email: z.string().trim().email("Invalid email").max(255),
  password: z.string().min(6, "Min 6 characters").max(72),
});

export default function QualityLogin() {
  const navigate = useNavigate();

  const panelRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const formCardRef = useRef<HTMLDivElement>(null);
  const badgeRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const subRef = useRef<HTMLParagraphElement>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
      tl.fromTo(leftRef.current, { x: -40, opacity: 0 }, { x: 0, opacity: 1, duration: 0.8 })
        .fromTo(
          formCardRef.current,
          { x: 40, opacity: 0, scale: 0.96 },
          { x: 0, opacity: 1, scale: 1, duration: 0.7, ease: "back.out(1.4)" },
          "-=0.5",
        )
        .fromTo(
          badgeRef.current,
          { y: -10, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.4 },
          "-=0.3",
        )
        .fromTo(
          [titleRef.current, subRef.current],
          { y: 14, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.4, stagger: 0.08 },
          "-=0.2",
        )
        .fromTo(
          fieldsRef.current?.children ?? [],
          { y: 14, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.35, stagger: 0.07 },
          "-=0.15",
        )
        .fromTo(
          btnRef.current,
          { y: 14, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.35 },
          "-=0.1",
        )
        .fromTo(footerRef.current, { opacity: 0 }, { opacity: 1, duration: 0.3 }, "-=0.15");
    });
    return () => ctx.revert();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = schema.safeParse({ email, password });
    if (!parsed.success) {
      const msg = parsed.error.issues[0].message;
      setError(msg);
      toast.error(msg);
      return;
    }

    setLoading(true);
    try {
      await passwordLogin(supabase, parsed.data.email, parsed.data.password);

      if (rememberMe) {
        localStorage.setItem("quality_remember", "true");
      } else {
        localStorage.removeItem("quality_remember");
      }

      toast.success("Welcome back");
      navigate("/", { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      const msg = message.includes("Invalid login")
        ? "Invalid credentials. Please check your Employee ID and password."
        : message || "Authentication failed";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex">
      {/* ── LEFT PANEL: Quality-themed visual ─────────────── */}
      <div
        ref={leftRef}
        className="hidden lg:flex relative w-[48%] overflow-hidden"
        style={{
          background: "linear-gradient(160deg, #0c1220 0%, #111d33 30%, #162544 60%, #0f1c30 100%)",
        }}
      >
        {/* Subtle grid pattern */}
        <div
          className="absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage:
              "linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)",
            backgroundSize: "48px 48px",
          }}
        />

        {/* Radial accent glow */}
        <div
          className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[500px] h-[500px] rounded-full opacity-[0.07]"
          style={{
            background: "radial-gradient(circle, #3b82f6 0%, transparent 70%)",
          }}
        />

        {/* Content */}
        <div className="relative z-10 flex flex-col justify-between p-12 xl:p-16 h-full">
          {/* Top: Brand */}
          <div className="flex items-center gap-3">
            <div className="grid place-items-center rounded-xl bg-gradient-to-br from-blue-500/20 to-blue-600/10 p-2.5 border border-blue-500/20">
              <Activity className="h-6 w-6 text-blue-400" strokeWidth={2.5} />
            </div>
            <div className="flex flex-col leading-none">
              <span className="font-display font-bold tracking-tight text-xl text-white">
                BigFox<span className="text-blue-400"> Pulse</span>
              </span>
              <span className="text-[10px] uppercase tracking-[0.2em] text-blue-300/50 mt-1">
                Production Dashboard
              </span>
            </div>
          </div>

          {/* Center: Value proposition */}
          <div className="flex-1 flex flex-col justify-center max-w-md">
            <div className="space-y-8">
              {/* Icon cluster */}
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-blue-500/10 border border-blue-500/20 grid place-items-center">
                  <ClipboardCheck className="h-5 w-5 text-blue-400" />
                </div>
                <div className="h-10 w-10 rounded-lg bg-emerald-500/10 border border-emerald-500/20 grid place-items-center">
                  <Search className="h-5 w-5 text-emerald-400" />
                </div>
                <div className="h-10 w-10 rounded-lg bg-amber-500/10 border border-amber-500/20 grid place-items-center">
                  <CheckCircle2 className="h-5 w-5 text-amber-400" />
                </div>
              </div>

              <div>
                <h2 className="text-3xl xl:text-4xl font-display font-bold text-white leading-tight tracking-tight">
                  Quality at
                  <br />
                  every stage.
                </h2>
                <p className="text-blue-200/50 text-base mt-4 leading-relaxed max-w-sm">
                  Inspect. Verify. Deliver.
                  <br />
                  Ensure every product meets the highest standards before it leaves the floor.
                </p>
              </div>

              {/* Feature pills */}
              <div className="flex flex-wrap gap-2">
                {[
                  "Quality Inspections",
                  "Production Compliance",
                  "Defect Tracking",
                  "Delivery Verification",
                ].map((f) => (
                  <span
                    key={f}
                    className="text-xs px-3 py-1.5 rounded-full border border-blue-500/15 text-blue-300/60 bg-blue-500/5"
                  >
                    {f}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Bottom: Footer */}
          <div className="text-xs text-blue-200/30">
            &copy; {new Date().getFullYear()} BigFox Pulse. All rights reserved.
          </div>
        </div>
      </div>

      {/* ── RIGHT PANEL: Login form ──────────────────────── */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-8 bg-[#f8f9fb]">
        <div ref={formCardRef} className="w-full max-w-[420px]">
          {/* Mobile brand (visible on small screens) */}
          <div className="lg:hidden flex items-center gap-2.5 mb-8 justify-center">
            <div className="grid place-items-center rounded-xl bg-gradient-primary p-2 shadow-glow-primary">
              <Activity className="h-6 w-6 text-primary-foreground" strokeWidth={2.5} />
            </div>
            <div className="flex flex-col leading-none">
              <span className="font-display font-bold tracking-tight text-xl text-foreground">
                BigFox<span className="text-gradient"> Pulse</span>
              </span>
              <span className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground mt-1">
                Production Dashboard
              </span>
            </div>
          </div>

          {/* Role badge */}
          <div ref={badgeRef} className="flex justify-center mb-5">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-blue-50 border border-blue-200/80">
              <ShieldCheck className="h-4 w-4 text-blue-600" />
              <span className="text-xs font-semibold tracking-wide uppercase text-blue-700">
                Quality Control
              </span>
            </div>
          </div>

          {/* Heading */}
          <h1
            ref={titleRef}
            className="text-2xl sm:text-[1.7rem] font-display font-bold text-center text-gray-900 tracking-tight"
          >
            Quality Control Portal
          </h1>
          <p ref={subRef} className="text-sm text-gray-500 text-center mt-2 mb-7 leading-relaxed">
            Sign in to manage inspections, quality checks
            <br className="hidden sm:block" /> and production compliance.
          </p>

          {/* Form card */}
          <div className="bg-white rounded-2xl border border-gray-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.03)] p-7 sm:p-8">
            <form onSubmit={submit} className="space-y-5">
              <div ref={fieldsRef} className="space-y-4">
                {/* Email / Employee ID */}
                <div>
                  <label
                    htmlFor="quality-email"
                    className="block text-sm font-medium text-gray-700 mb-1.5"
                  >
                    Employee ID / Username
                  </label>
                  <input
                    id="quality-email"
                    type="email"
                    required
                    maxLength={255}
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    className="w-full rounded-lg border border-gray-200 bg-gray-50/50 px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 outline-none transition-all focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-500/10"
                  />
                </div>

                {/* Password */}
                <div>
                  <div className="flex justify-between items-center mb-1.5">
                    <label
                      htmlFor="quality-password"
                      className="block text-sm font-medium text-gray-700"
                    >
                      Password
                    </label>
                    <Link
                      to="/forgot-password"
                      className="text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors"
                    >
                      Forgot password?
                    </Link>
                  </div>
                  <div className="relative">
                    <input
                      id="quality-password"
                      type={showPassword ? "text" : "password"}
                      required
                      minLength={6}
                      maxLength={72}
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      className="w-full rounded-lg border border-gray-200 bg-gray-50/50 px-3.5 py-2.5 pr-11 text-sm text-gray-900 placeholder:text-gray-400 outline-none transition-all focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-500/10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((s) => !s)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4.5 w-4.5" />
                      ) : (
                        <Eye className="h-4.5 w-4.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Remember me */}
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={rememberMe}
                    onClick={() => setRememberMe((r) => !r)}
                    className={`h-4 w-4 rounded border-2 flex items-center justify-center transition-all ${
                      rememberMe
                        ? "bg-blue-600 border-blue-600"
                        : "border-gray-300 bg-white hover:border-gray-400"
                    }`}
                  >
                    {rememberMe && (
                      <svg
                        className="h-2.5 w-2.5 text-white"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="2 6 5 9 10 3" />
                      </svg>
                    )}
                  </button>
                  <span className="text-sm text-gray-600 select-none">Remember me</span>
                </div>
              </div>

              {/* Error message */}
              {error && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700 flex items-start gap-2">
                  <span className="text-red-500 mt-0.5 shrink-0">!</span>
                  {error}
                </div>
              )}

              {/* Submit button */}
              <button
                ref={btnRef}
                type="submit"
                disabled={loading}
                className="w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed transition-all shadow-[0_1px_2px_rgba(37,99,235,0.3),0_4px_12px_rgba(37,99,235,0.15)] hover:shadow-[0_1px_3px_rgba(37,99,235,0.4),0_6px_16px_rgba(37,99,235,0.2)]"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    Sign In
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Footer */}
          <div ref={footerRef} className="text-center text-sm text-gray-500 mt-6">
            Not a Quality member?{" "}
            <Link
              to="/login"
              className="text-blue-600 hover:text-blue-700 font-medium transition-colors"
            >
              General sign in
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
