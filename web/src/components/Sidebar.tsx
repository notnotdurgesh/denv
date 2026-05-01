import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Button } from './ui/button';
import { LayoutDashboard, Users, LogOut, LockKeyhole, Tags, ShieldAlert, BookOpen, Briefcase, ChevronDown, Building2, Plus, Check, Shield, Mail, X, Loader2, Sun, Moon, Monitor, Settings, Cog } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useOrg } from '../context/OrgContext';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator, DropdownMenuLabel } from './ui/dropdown-menu';
import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { api } from '../api/client';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';

const getNavItems = () => [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/vault', icon: Briefcase, label: 'My Vault' },
];

const getTeamItems = (isAdmin: boolean) => [
  { to: '/users', icon: Users, label: 'Team Members' },
  ...(isAdmin ? [{ to: '/presets', icon: Tags, label: 'Access Presets' }] : []),
  ...(isAdmin ? [{ to: '/audit-logs', icon: ShieldAlert, label: 'Audit Logs' }] : []),
  ...(isAdmin ? [{ to: '/team/settings', icon: Cog, label: 'Team Settings' }] : []),
];

const secondaryItems = [
  { to: '/docs', icon: BookOpen, label: 'Documentation' },
  { to: '/settings', icon: Settings, label: 'Settings' },
];

export default function Sidebar() {
  const { user, logout } = useAuth();
  const { orgs, currentOrg, setCurrentOrgById, refreshOrgs, isOrgAdmin, currentOrgRole } = useOrg();
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, setTheme } = useTheme();
  const [isCreateOrgOpen, setIsCreateOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [loading, setLoading] = useState(false);

  // Pending invitations state
  const [pendingInvites, setPendingInvites] = useState<any[]>([]);
  const [acceptingInvite, setAcceptingInvite] = useState<string | null>(null);
  const [decliningInvite, setDecliningInvite] = useState<string | null>(null);

  // Check if user is on onboarding page
  const isOnboarding = location.pathname === '/onboarding';

  // Fetch pending invitations
  useEffect(() => {
    if (user && !isOnboarding) {
      loadPendingInvites();
    }
  }, [user, isOnboarding]);

  const loadPendingInvites = async () => {
    try {
      const data = await api.getPendingInvitations();
      setPendingInvites(data.invitations || []);
    } catch (err) {
      console.error('Failed to load pending invitations:', err);
    }
  };

  const handleAcceptInvite = async (token: string) => {
    setAcceptingInvite(token);
    try {
      await api.acceptInvitation({ token });
      await loadPendingInvites();
      await refreshOrgs();
    } catch (err: any) {
      console.error('Failed to accept invitation:', err);
    } finally {
      setAcceptingInvite(null);
    }
  };

  const handleDeclineInvite = async (token: string) => {
    setDecliningInvite(token);
    try {
      await api.declineInvitation({ token });
      await loadPendingInvites();
    } catch (err: any) {
      console.error('Failed to decline invitation:', err);
    } finally {
      setDecliningInvite(null);
    }
  };

  // MFA state
  const [isMfaOpen, setIsMfaOpen] = useState(false);
  const [mfaSetupData, setMfaSetupData] = useState<{ secret: string; qrCodeImage: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaLoading, setMfaLoading] = useState(false);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const handleCreateOrg = async () => {
    if (!newOrgName) return;
    setLoading(true);
    try {
      await api.createOrg({ name: newOrgName });
      await refreshOrgs();
      setIsCreateOrgOpen(false);
      setNewOrgName('');
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSetup = async () => {
    setMfaError('');
    setMfaLoading(true);
    try {
      if (user?.mfaEnabled) {
        // Disable
        await api.disableMfa({ code: mfaCode });
        if (user) user.mfaEnabled = false; // Optimistic update
        setIsMfaOpen(false);
        setMfaCode('');
      } else if (!mfaSetupData) {
        // Start setup
        const data = await api.setupMfa();
        setMfaSetupData(data);
      } else {
        // Verify setup
        await api.verifyMfaSetup({ code: mfaCode });
        if (user) user.mfaEnabled = true; // Optimistic update
        setIsMfaOpen(false);
        setMfaSetupData(null);
        setMfaCode('');
      }
    } catch (err: any) {
      setMfaError(err.message);
    } finally {
      setMfaLoading(false);
    }
  };

  const initials = user?.name?.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2) ?? '?';

  return (
    <aside className="w-60 min-h-screen bg-sidebar fixed top-0 left-0 bottom-0 z-50 flex flex-col border-r border-sidebar-border">
      <div className="px-5 py-5 flex items-center gap-3">
        <div className="w-7 h-7 rounded-lg bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
          <LockKeyhole size={15} />
        </div>
        <div className="font-bold text-base tracking-tight text-sidebar-foreground">
          DenV
        </div>
      </div>

      <div className="px-3 pb-4">
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className={isOnboarding ? "opacity-50 pointer-events-none" : ""}>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" className="w-full h-11 justify-between px-3 rounded-xl bg-sidebar-accent/20 border border-sidebar-border/50 hover:bg-sidebar-accent/50 hover:border-sidebar-border transition-all duration-200 group active:scale-[0.98]">
                      <div className="flex items-center gap-2.5 overflow-hidden">
                        <div className="h-6 w-6 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 border border-primary/10">
                          <Building2 size={13} />
                        </div>
                        <span className="text-sm font-semibold text-sidebar-foreground truncate tracking-tight">
                          {currentOrg?.name || 'Select Team'}
                        </span>
                        {currentOrgRole && (
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md uppercase tracking-wide shrink-0 ${
                            currentOrgRole === 'owner'
                              ? 'bg-amber-500/20 text-amber-600 border border-amber-500/30'
                              : currentOrgRole === 'admin'
                              ? 'bg-orange-500/20 text-orange-600 border border-orange-500/30'
                              : 'bg-blue-500/20 text-blue-600 border border-blue-500/30'
                          }`}>
                            {currentOrgRole}
                          </span>
                        )}
                      </div>
                      <ChevronDown size={14} className="text-muted-foreground/40 group-hover:text-sidebar-foreground transition-colors" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-56 p-1.5" align="start" sideOffset={8}>
                    <div className="px-2 py-1.5 text-[10px] uppercase font-bold tracking-widest text-muted-foreground/60">Your Teams</div>
                    <div className="flex flex-col gap-0.5">
                      {orgs.map(org => (
                        <DropdownMenuItem 
                          key={org.id} 
                          onClick={() => setCurrentOrgById(org.id)}
                          className={`flex items-center justify-between rounded-lg cursor-pointer transition-all ${
                            currentOrg?.id === org.id 
                              ? 'bg-primary/10 text-primary font-bold' 
                              : 'text-sidebar-foreground/70 hover:bg-sidebar-accent'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 overflow-hidden">
                            <div className={`h-6 w-6 rounded-md flex items-center justify-center text-[10px] font-bold ${
                              currentOrg?.id === org.id ? 'bg-primary/20' : 'bg-muted/50'
                            }`}>
                              {org.name.charAt(0).toUpperCase()}
                            </div>
                            <span className="truncate">{org.name}</span>
                          </div>
                          {currentOrg?.id === org.id && <Check size={14} className="shrink-0" />}
                        </DropdownMenuItem>
                      ))}
                    </div>
                    <DropdownMenuSeparator className="my-1.5 opacity-50" />
                    <DropdownMenuItem 
                      onClick={() => setIsCreateOrgOpen(true)} 
                      className="rounded-lg gap-2.5 cursor-pointer text-primary font-semibold hover:bg-primary/5"
                    >
                      <div className="h-6 w-6 rounded-md bg-primary/10 flex items-center justify-center">
                        <Plus size={14} />
                      </div>
                      New Team
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </TooltipTrigger>
            {isOnboarding && (
              <TooltipContent>
                <p>Finish onboarding first</p>
              </TooltipContent>
            )}
          </Tooltip>
        </TooltipProvider>
      </div>

      <nav className="flex-1 px-3 py-2 flex flex-col gap-5">
        <div>
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest px-3 py-1.5 mb-1 opacity-50">
            Management
          </div>
          <div className="flex flex-col gap-0.5">
            {getNavItems().map(item => (
              <TooltipProvider key={item.to}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className={isOnboarding ? "opacity-50 pointer-events-none" : ""}>
                      <NavLink
                        to={item.to}
                        end={item.to === '/dashboard'}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-all duration-200 ${
                            isActive
                              ? 'bg-primary/10 text-primary shadow-[0_1px_4px_-1px_rgba(var(--primary),0.1)]'
                              : 'text-sidebar-foreground/60 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground hover:translate-x-0.5'
                          }`
                        }
                      >
                        <item.icon size={15} className="opacity-80 shrink-0" />
                        {item.label}
                      </NavLink>
                    </div>
                  </TooltipTrigger>
                  {isOnboarding && (
                    <TooltipContent>
                      <p>Finish onboarding first</p>
                    </TooltipContent>
                  )}
                </Tooltip>
              </TooltipProvider>
            ))}
          </div>
        </div>

        <div>
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest px-3 py-1.5 mb-1 opacity-50">
            Team
          </div>
          <div className="flex flex-col gap-0.5">
            {getTeamItems(isOrgAdmin).map(item => (
              <TooltipProvider key={item.to}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className={isOnboarding ? "opacity-50 pointer-events-none" : ""}>
                      <NavLink
                        to={item.to}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-all duration-200 ${
                            isActive
                              ? 'bg-primary/10 text-primary shadow-[0_1px_4px_-1px_rgba(var(--primary),0.1)]'
                              : 'text-sidebar-foreground/60 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground hover:translate-x-0.5'
                          }`
                        }
                      >
                        <item.icon size={15} className="opacity-80 shrink-0" />
                        {item.label}
                      </NavLink>
                    </div>
                  </TooltipTrigger>
                  {isOnboarding && (
                    <TooltipContent>
                      <p>Finish onboarding first</p>
                    </TooltipContent>
                  )}
                </Tooltip>
              </TooltipProvider>
            ))}
          </div>
        </div>

        <div>
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest px-3 py-1.5 mb-1 opacity-50">
            Resources
          </div>
          <div className="flex flex-col gap-0.5">
            {secondaryItems.map(item => (
              <TooltipProvider key={item.to}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className={isOnboarding ? "opacity-50 pointer-events-none" : ""}>
                      <NavLink
                        to={item.to}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-all duration-200 ${
                            isActive
                              ? 'bg-primary/10 text-primary shadow-[0_1px_4px_-1px_rgba(var(--primary),0.1)]'
                              : 'text-sidebar-foreground/60 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground hover:translate-x-0.5'
                          }`
                        }
                      >
                        <item.icon size={15} className="opacity-80 shrink-0" />
                        {item.label}
                      </NavLink>
                    </div>
                  </TooltipTrigger>
                  {isOnboarding && (
                    <TooltipContent>
                      <p>Finish onboarding first</p>
                    </TooltipContent>
                  )}
                </Tooltip>
              </TooltipProvider>
            ))}
          </div>
        </div>
      </nav>

      {/* Pending Invitations Section */}
      {!isOnboarding && pendingInvites.length > 0 && (
        <div className="px-3 pb-3">
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest px-3 py-1.5 mb-1 opacity-50">
            Pending Invites
          </div>
          <div className="flex flex-col gap-1.5">
            {pendingInvites.map((invite) => (
              <div key={invite.id} className="p-2.5 rounded-xl bg-primary/5 border border-primary/10">
                <div className="flex items-start gap-2 mb-2">
                  <div className="h-6 w-6 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Mail size={12} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-foreground truncate">
                      {invite.org_name}
                    </div>
                    <div className="text-[10px] text-muted-foreground truncate">
                      Invited by {invite.inviter_name}
                    </div>
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    onClick={() => handleAcceptInvite(invite.token)}
                    disabled={acceptingInvite === invite.token}
                    className="flex-1 h-7 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {acceptingInvite === invite.token ? <Loader2 size={12} className="animate-spin" /> : 'Accept'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleDeclineInvite(invite.token)}
                    disabled={decliningInvite === invite.token}
                    className="flex-1 h-7 text-xs font-bold rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    {decliningInvite === invite.token ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="p-3 border-t border-sidebar-border/50">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <div className="flex items-center gap-3 p-2 rounded-xl bg-sidebar-accent/20 border border-sidebar-border/30 transition-all hover:bg-sidebar-accent/40 cursor-pointer group">
              <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center text-xs font-bold shrink-0 shadow-sm">
                {initials}
              </div>
              <div className="flex-1 overflow-hidden">
                <div className="text-sm font-semibold text-sidebar-foreground/90 truncate leading-tight group-hover:text-sidebar-foreground transition-colors">{user?.name}</div>
              </div>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-56 p-1.5" align="end" sideOffset={8}>
            <DropdownMenuLabel className="font-normal">
              <div className="flex flex-col space-y-1">
                <p className="text-sm font-medium leading-none">{user?.name}</p>
                <p className="text-xs leading-none text-muted-foreground">{user?.email}</p>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { setIsMfaOpen(true); setMfaSetupData(null); setMfaCode(''); setMfaError(''); }} className="cursor-pointer gap-2">
              <Shield size={14} className={user?.mfaEnabled ? "text-emerald-500" : "text-muted-foreground"} />
              {user?.mfaEnabled ? 'Disable Two-Factor Auth' : 'Enable Two-Factor Auth'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-bold uppercase tracking-widest text-muted-foreground/60">
              Theme
            </DropdownMenuLabel>
            <div className="flex gap-1 px-1 py-1">
              <button
                onClick={() => setTheme('light')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  theme === 'light' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent'
                }`}
              >
                <Sun size={14} />
                Light
              </button>
              <button
                onClick={() => setTheme('dark')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  theme === 'dark' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent'
                }`}
              >
                <Moon size={14} />
                Dark
              </button>
              <button
                onClick={() => setTheme('system')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  theme === 'system' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent'
                }`}
              >
                <Monitor size={14} />
                Auto
              </button>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={handleLogout} className="cursor-pointer text-destructive focus:bg-destructive/10 focus:text-destructive gap-2">
              <LogOut size={14} />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog open={isCreateOrgOpen} onOpenChange={setIsCreateOrgOpen}>
        <DialogContent className="sm:max-w-100 rounded-2xl bg-sidebar border-sidebar-border">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold tracking-tight text-sidebar-foreground">Create New Team</DialogTitle>
          </DialogHeader>
          <div className="py-4 space-y-2">
            <Label htmlFor="org-name" className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">Team Name</Label>
            <Input 
              id="org-name"
              placeholder="e.g. Acme Engineering" 
              className="bg-sidebar-accent/30 border-sidebar-border text-sidebar-foreground h-11"
              value={newOrgName}
              onChange={e => setNewOrgName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button onClick={handleCreateOrg} disabled={loading || !newOrgName} className="w-full h-11 rounded-xl font-bold">
              {loading ? 'Creating...' : 'Create Team'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isMfaOpen} onOpenChange={setIsMfaOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl bg-sidebar border-sidebar-border">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold tracking-tight text-sidebar-foreground">
              {user?.mfaEnabled ? 'Disable Two-Factor Authentication' : 'Enable Two-Factor Authentication'}
            </DialogTitle>
          </DialogHeader>
          <div className="py-4 space-y-4 flex flex-col items-center">
            {user?.mfaEnabled ? (
              <div className="text-sm text-muted-foreground text-center mb-4">
                Enter your 6-digit authenticator code to disable Two-Factor Authentication.
              </div>
            ) : mfaSetupData ? (
              <>
                <div className="text-sm text-muted-foreground text-center">
                  Scan this QR code with your authenticator app (e.g. Google Authenticator, Authy).
                </div>
                <div className="bg-card p-2 rounded-xl shadow-sm border border-border">
                  <img src={mfaSetupData.qrCodeImage} alt="MFA QR Code" className="w-48 h-48" />
                </div>
                <div className="text-xs font-mono bg-muted p-2 rounded text-muted-foreground w-full text-center">
                  {mfaSetupData.secret}
                </div>
              </>
            ) : (
              <div className="text-sm text-muted-foreground text-center mb-4">
                Two-Factor Authentication adds an extra layer of security to your account.
              </div>
            )}

            {(user?.mfaEnabled || mfaSetupData) && (
              <div className="space-y-2 w-full mt-4">
                <Label htmlFor="mfa-code" className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1">Authenticator Code</Label>
                <Input 
                  id="mfa-code"
                  placeholder="000000" 
                  maxLength={6}
                  className="bg-sidebar-accent/30 border-sidebar-border text-sidebar-foreground h-11 text-center tracking-widest text-lg font-mono"
                  value={mfaCode}
                  onChange={e => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </div>
            )}
            
            {mfaError && (
              <div className="text-destructive text-sm font-medium w-full text-center">{mfaError}</div>
            )}
          </div>
          <DialogFooter>
            <Button 
              onClick={handleMfaSetup} 
              disabled={mfaLoading || ((user?.mfaEnabled || mfaSetupData) ? mfaCode.length !== 6 : false)} 
              className="w-full h-11 rounded-xl font-bold"
            >
              {mfaLoading ? 'Processing...' : user?.mfaEnabled ? 'Disable 2FA' : mfaSetupData ? 'Verify & Enable' : 'Begin Setup'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
