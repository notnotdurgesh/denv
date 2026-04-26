import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { api } from "../api/client";
import { queryCache } from "../lib/queryClient";
import { motion } from "framer-motion";
import { generateRSAKeyPair, deriveKeyFromPassword, encryptSymmetric, decryptSymmetric, generateRandomHex, importPrivateKey } from "../lib/crypto";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LockKeyhole, Loader2, ArrowRight, Eye, EyeOff } from "lucide-react";

export default function LoginPage() {
  const { login, user, setPendingInvitation } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [isSetup, setIsSetup] = useState(false);
  const [publicRegEnabled, setPublicRegEnabled] = useState(false);
  const [isRegistering, setIsRegistering] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", password: "", mfaCode: "" });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const inviteToken = searchParams.get("invite_token");
  
  // MFA state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [tempToken, setTempToken] = useState("");

  useEffect(() => {
    if (user) {
      // Redirect based on isNewUser status
      if (user.isNewUser) {
        navigate("/onboarding");
      } else {
        navigate("/dashboard");
      }
      return;
    }
    api
      .setupStatus()
      .then((d) => {
        setIsSetup(d.needsSetup);
        setPublicRegEnabled(d.publicRegistrationEnabled);
        if (d.needsSetup) setIsRegistering(true);
      })
      .catch(() => setError("Backend unavailable"))
      .finally(() => setInitLoading(false));
  }, [user, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (isRegistering || isSetup) {
        // Clear any existing session data before registering
        // This prevents issues when multiple users use the same system
        await api.logout().catch(() => {});
        queryCache.clear();
        
        // Generate RSA Key Pair
        const { publicKeyPem, privateKeyPem } = await generateRSAKeyPair();
        // Encrypt private key with password
        const saltHex = await generateRandomHex(16);
        const wrapKey = await deriveKeyFromPassword(form.password, saltHex);

        const encryptedPrivateKeyData = await encryptSymmetric(privateKeyPem, wrapKey);
        const encryptedPrivateKeyStr = JSON.stringify({ ...encryptedPrivateKeyData, salt: saltHex });

        const registerResponse = await api.register({
          email: form.email,
          name: form.name,
          password: form.password,
          publicKey: publicKeyPem,
          encryptedPrivateKey: encryptedPrivateKeyStr,
          inviteToken
        });
        
        if (registerResponse.pendingInvitation) {
          setPendingInvitation(registerResponse.pendingInvitation);
        }
        
        const loginData = await api.login({ email: form.email, password: form.password });
        const cryptoKey = await importPrivateKey(privateKeyPem, false);
        await login({
          ...loginData.user,
          privateKey: cryptoKey,
          publicKey: publicKeyPem
        });
      } else {
        const data = await api.login({ email: form.email, password: form.password });
        
        if (data.mfaRequired) {
          setMfaRequired(true);
          setTempToken(data.tempToken);
          setLoading(false);
          return;
        }

        if (!data.user.publicKey) {
          throw new Error("User missing E2EE keys. Please re-register.");
        }
        
        // Fetch encrypted private key from dedicated endpoint
        const keyData = await api.getPrivateKey();
        if (!keyData.encryptedPrivateKey) {
          throw new Error("User missing E2EE keys. Please re-register.");
        }
        
        const encryptedKeyObj = JSON.parse(keyData.encryptedPrivateKey);
        const saltHex = encryptedKeyObj.salt || "00000000000000000000000000000000";
        const wrapKey = await deriveKeyFromPassword(form.password, saltHex);
        const privateKeyPem = await decryptSymmetric(encryptedKeyObj, wrapKey);
        const cryptoKey = await importPrivateKey(privateKeyPem, false);
        
        // Pass it to context to save in state and IndexedDB
        await login({
          ...data.user,
          privateKey: cryptoKey,
          publicKey: data.user.publicKey
        });
      }
      navigate("/dashboard");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await api.verifyMfaLogin({ tempToken, code: form.mfaCode });
      if (!data.user.publicKey) {
        throw new Error("User missing E2EE keys. Please re-register.");
      }

      // Fetch encrypted private key from dedicated endpoint
      const keyData = await api.getPrivateKey();
      if (!keyData.encryptedPrivateKey) {
        throw new Error("User missing E2EE keys. Please re-register.");
      }

      const encryptedKeyObj = JSON.parse(keyData.encryptedPrivateKey);
      const saltHex = encryptedKeyObj.salt || "00000000000000000000000000000000";
      const wrapKey = await deriveKeyFromPassword(form.password, saltHex);
      const privateKeyPem = await decryptSymmetric(encryptedKeyObj, wrapKey);
      const cryptoKey = await importPrivateKey(privateKeyPem, false);
      
      await login({
        ...data.user,
        privateKey: cryptoKey,
        publicKey: data.user.publicKey
      });
      navigate("/dashboard");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (initLoading) {
    return (
      <div className="min-h-svh bg-background flex flex-col items-center justify-center relative overflow-hidden">
        <Loader2 className="animate-spin text-primary w-10 h-10" />
      </div>
    );
  }

  return (
    <div className="min-h-svh bg-background flex flex-col items-center justify-center relative overflow-hidden p-6 font-sans">
      {/* Dynamic Background */}
      <div className="absolute top-0 inset-x-0 h-px bg-linear-to-r from-transparent via-primary/30 to-transparent" />
      <div className="absolute top-[20%] left-1/2 -translate-x-1/2 w-200 h-100 bg-primary/10 blur-[150px] rounded-full pointer-events-none opacity-50" />

      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-lg z-10"
      >
        <div className="flex flex-col items-center mb-10 space-y-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary shadow-sm text-primary-foreground transform active:scale-95 transition-transform">
            <LockKeyhole className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-3xl font-bold tracking-tighter text-foreground leading-none">
              Den<span className="text-primary">V</span>
            </h1>
            <p className="text-sm uppercase tracking-[0.4em] text-muted-foreground/60 font-bold mt-2 ml-1">
              Universal Secrets Infrastructure
            </p>
          </div>
        </div>

        <Card className="rounded-2xl p-2 shadow-xl border-border bg-card overflow-hidden relative group">
          <div className="absolute inset-0 bg-linear-to-br from-primary/5 to-transparent pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-700" />

          <CardHeader className="space-y-2 pb-8 pt-8">
            <CardTitle className="text-3xl font-extrabold tracking-tight text-foreground">
              {isSetup ? "Bootstrap" : isRegistering ? "Join DenV" : "Login"}
            </CardTitle>
            <CardDescription className="text-muted-foreground text-base">
              {isSetup
                ? "Define the root administrator identity for this node."
                : isRegistering
                ? "Create your professional account on our universal infrastructure."
                : "Verify your identity to access secured environments."}
            </CardDescription>
          </CardHeader>

          <CardContent>
            <form id="auth-form" onSubmit={handleSubmit} className="space-y-6">
              {(isSetup || isRegistering) && (
                <div className="space-y-2">
                  <Label
                    htmlFor="name"
                    className="text-xs font-bold uppercase tracking-wider text-muted-foreground ml-1"
                  >
                    Name
                  </Label>
                  <Input
                    id="name"
                    placeholder="Your Name"
                    className="h-12 rounded-lg bg-background border-border px-4 focus:bg-background transition-all"
                    value={form.name}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, name: e.target.value }))
                    }
                    required
                  />
                </div>
              )}
              <div className="space-y-2">
                <Label
                  htmlFor="email"
                  className="text-xs font-bold uppercase tracking-wider text-muted-foreground ml-1"
                >
                  Email
                </Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="[EMAIL_ADDRESS]"
                  className="h-12 rounded-lg bg-background border-border px-4 focus:bg-background transition-all font-mono"
                  value={form.email}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, email: e.target.value }))
                  }
                  required
                />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between ml-1">
                  <Label
                    htmlFor="password"
                    className="text-xs font-bold uppercase tracking-wider text-muted-foreground"
                  >
                    Password
                  </Label>
                </div>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    placeholder="••••••••••••"
                    className="h-12 rounded-lg bg-background border-border px-4 pr-12 focus:bg-background transition-all font-mono"
                    value={form.password}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, password: e.target.value }))
                    }
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                  </button>
                </div>
              </div>

              {error && (
                <motion.div
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                >
                  <Alert
                    variant="destructive"
                    className="rounded-2xl bg-destructive/5 border-destructive/20 py-4"
                  >
                    <AlertDescription className="font-medium">
                      {error}
                    </AlertDescription>
                  </Alert>
                </motion.div>
              )}
            </form>
          </CardContent>

          <CardFooter className="flex-col pt-2 pb-8">
            <Button
              form="auth-form"
              type="submit"
              className="w-full h-12 rounded-lg text-base font-bold shadow-sm bg-primary hover:opacity-90 active:scale-[0.98] transition-all group"
              disabled={loading}
            >
              {loading ? (
                <Loader2 className="w-6 h-6 animate-spin text-primary-foreground" />
              ) : (
                <>
                  {isSetup
                    ? "Bootstrap System"
                    : isRegistering
                    ? "Create Account"
                    : "Authenticate Identity"}
                  <ArrowRight className="ml-2 h-4 w-4 group-hover:translate-x-1 transition-transform" />
                </>
              )}
            </Button>

            {!isSetup && publicRegEnabled && (
              <div className="w-full text-center mt-6">
                <button
                  onClick={() => setIsRegistering(!isRegistering)}
                  className="text-sm font-semibold text-muted-foreground hover:text-primary transition-colors border-b border-transparent hover:border-primary/30 pb-0.5"
                >
                  {isRegistering
                    ? "Already have an account? Sign in"
                    : "Don't have an account? Create one"}
                </button>
              </div>
            )}
          </CardFooter>
        </Card>

        <div className="text-center mt-8 text-muted-foreground/40 text-xs font-mono">
          SECURE PROTOCOL // AES-256-GCM ENCRYPTED
        </div>
      </motion.div>

      {/* MFA Dialog */}
      <Dialog open={mfaRequired} onOpenChange={setMfaRequired}>
        <DialogContent className="sm:max-w-md rounded-2xl bg-card border-border">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold tracking-tight text-foreground">Two-Factor Authentication</DialogTitle>
            <DialogDescription>
              Enter the 6-digit code from your authenticator app to continue.
            </DialogDescription>
          </DialogHeader>
          <form id="mfa-form" onSubmit={handleMfaSubmit} className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="mfaCode" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Authenticator Code</Label>
              <Input
                id="mfaCode"
                placeholder="000000"
                className="h-12 rounded-lg bg-background border-border px-4 text-center tracking-widest text-lg font-mono"
                value={form.mfaCode}
                onChange={(e) => setForm((p) => ({ ...p, mfaCode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                required
                maxLength={6}
                autoFocus
              />
            </div>
            {error && (
              <Alert variant="destructive" className="rounded-xl bg-destructive/5 border-destructive/20 py-3">
                <AlertDescription className="font-medium text-sm">{error}</AlertDescription>
              </Alert>
            )}
          </form>
          <DialogFooter>
            <Button
              form="mfa-form"
              type="submit"
              className="w-full h-11 rounded-lg font-bold"
              disabled={loading || form.mfaCode.length !== 6}
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify Identity"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
