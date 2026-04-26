import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "../context/AuthContext";
import { useOrg } from "../context/OrgContext";
import { api } from "../api/client";
import { useToast } from "@/hooks/use-toast";
import { generateRandomHex, encryptAsymmetric } from "../lib/crypto";
import {
  Rocket,
  Building2,
  LayoutGrid,
  Key,
  Users,
  ArrowRight,
  Check,
  Sparkles,
  Shield,
  Zap,
  ChevronRight,
  ChevronLeft,
  X,
  Loader2,
  UserPlus,
  Mail,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";

type OnboardingStep = "welcome" | "view-invites" | "create-org" | "invite-robot" | "create-project" | "invite-team" | "add-secret" | "complete";

export default function OnboardingPage() {
  const { user, refresh, pendingInvitation, setPendingInvitation } = useAuth();
  const { orgs, refreshOrgs } = useOrg();
  const { toast } = useToast();
  const navigate = useNavigate();
  
  const [currentStep, setCurrentStep] = useState<OnboardingStep>("welcome");
  const [loading, setLoading] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  
  // State for invitations from API (for new users who just registered)
  const [userInvites, setUserInvites] = useState<any[]>([]);
  const [acceptingInviteId, setAcceptingInviteId] = useState<string | null>(null);

  useEffect(() => {
    // Check if user has already completed onboarding using isNewUser field
    const checkOnboardingStatus = async () => {
      try {
        if (user && !user.isNewUser) {
          // User has already completed onboarding - go to dashboard
          navigate("/dashboard");
          return;
        }
        
        // Check for pending invitations for new users
        if (user?.isNewUser) {
          try {
            const invitesData = await api.getPendingInvitations();
            if (invitesData.invitations && invitesData.invitations.length > 0) {
              setUserInvites(invitesData.invitations);
            }
          } catch (err) {
            console.error("Error loading invitations:", err);
          }
        }
      } catch (err) {
        console.error("Error checking onboarding status:", err);
      } finally {
        setCheckingStatus(false);
      }
    };

    checkOnboardingStatus();
  }, [user, navigate]);
  
  // Form states
  const [orgName, setOrgName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [projectRepo, setProjectRepo] = useState("");
  const [teamEmail, setTeamEmail] = useState("");
  const [teamMessage, setTeamMessage] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [secretValue, setSecretValue] = useState("");
  
  const [createdOrgId, setCreatedOrgId] = useState<string | null>(null);
  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null);
  const [invitedEmails, setInvitedEmails] = useState<{ email: string; message: string }[]>([]);
  const [addedSecrets, setAddedSecrets] = useState<{ key: string; value: string }[]>([]);

  const steps: { key: OnboardingStep; title: string; icon: any }[] = [
    { key: "welcome", title: "Welcome", icon: Sparkles },
    { key: "view-invites", title: "Team Invites", icon: Mail },
    { key: "invite-robot", title: "Join Team", icon: UserPlus },
    { key: "create-org", title: "Create Team", icon: Building2 },
    { key: "create-project", title: "Create Project", icon: LayoutGrid },
    { key: "invite-team", title: "Invite Team", icon: Users },
    { key: "add-secret", title: "Add Secret", icon: Key },
    { key: "complete", title: "Complete", icon: Rocket },
  ];

  const currentStepIndex = steps.findIndex((s) => s.key === currentStep);
  const progress = ((currentStepIndex + 1) / steps.length) * 100;

  const handleNext = async () => {
    if (currentStep === "welcome") {
      // Check if there's a pending invitation from registration
      if (pendingInvitation) {
        setCurrentStep("invite-robot");
      } else if (userInvites.length > 0) {
        // New user with invitations - show invitations page
        setCurrentStep("view-invites");
      } else {
        setCurrentStep("create-org");
      }
    } else if (currentStep === "invite-robot") {
      await handleAcceptInvitation();
      setCurrentStep("create-org");
    } else if (currentStep === "view-invites") {
      // User chose to skip viewing invites, go to create org
      setCurrentStep("create-org");
    } else if (currentStep === "create-org") {
      await handleCreateOrg();
    } else if (currentStep === "create-project") {
      await handleCreateProject();
    } else if (currentStep === "invite-team") {
      setCurrentStep("add-secret");
    } else if (currentStep === "add-secret") {
      await handleFinish();
    }
  };

  const handleBack = () => {
    if (currentStep === "invite-robot") setCurrentStep("welcome");
    else if (currentStep === "view-invites") setCurrentStep("welcome");
    else if (currentStep === "create-org") {
      if (pendingInvitation) setCurrentStep("invite-robot");
      else if (userInvites.length > 0) setCurrentStep("view-invites");
      else setCurrentStep("welcome");
    }
    else if (currentStep === "create-project") setCurrentStep("create-org");
    else if (currentStep === "invite-team") setCurrentStep("create-project");
    else if (currentStep === "add-secret") setCurrentStep("invite-team");
  };

  const handleSkip = () => {
    if (currentStep === "invite-robot") {
      // Skip accepting invitation, go to create org
      setPendingInvitation(null);
      setCurrentStep("create-org");
    } else if (currentStep === "invite-team") setCurrentStep("add-secret");
    else if (currentStep === "add-secret") setCurrentStep("complete");
  };

  const handleAcceptInvitation = async () => {
    if (!pendingInvitation) return;
    
    setLoading(true);
    try {
      await api.acceptInvitationByToken({ token: pendingInvitation.token });
      toast({ title: "Success", description: `You're now a member of ${pendingInvitation.orgName}!` });
      await refreshOrgs();
      setPendingInvitation(null);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptInviteFromList = async (invite: any) => {
    setAcceptingInviteId(invite.id);
    setLoading(true);
    try {
      await api.acceptInvitation({ token: invite.token });
      toast({ title: "Success", description: `You're now a member of ${invite.org_name}!` });
      await refreshOrgs();
      
      // Mark onboarding as complete since they joined a team
      await api.completeOnboarding();
      await refresh();
      
      // Go directly to dashboard - skip all other onboarding steps
      toast({ title: "Welcome!", description: "You're all set up and ready to go!" });
      
      // Force full page reload to ensure clean state and proper navigation
      window.location.href = "/dashboard";
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
      setLoading(false);
      setAcceptingInviteId(null);
    }
  };

  const handleCreateOrg = async () => {
    if (!orgName.trim()) {
      toast({ title: "Error", description: "Please enter a team name", variant: "destructive" });
      return;
    }
    
    setLoading(true);
    try {
      const org = await api.createOrg({ name: orgName });
      setCreatedOrgId(org.id);
      await refreshOrgs();
      toast({ title: "Success", description: "Team created successfully!" });
      setCurrentStep("create-project");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleCreateProject = async () => {
    if (!projectName.trim()) {
      toast({ title: "Error", description: "Please enter a project name", variant: "destructive" });
      return;
    }
    
    setLoading(true);
    try {
      if (!user?.publicKey) throw new Error("Missing public key");
      
      const projectMasterKey = await generateRandomHex(32);
      const encryptedProjectKey = await encryptAsymmetric(user.publicKey, projectMasterKey);
      
      const project = await api.createProject(
        { 
          name: projectName, 
          description: projectDescription, 
          github_repo: projectRepo,
          encryptedProjectKey 
        }, 
        createdOrgId || orgs[0]?.id
      );
      setCreatedProjectId(project.id);
      toast({ title: "Success", description: "Project created successfully!" });
      setCurrentStep("invite-team");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleInviteTeam = () => {
    if (!teamEmail.trim() || !teamEmail.includes("@")) {
      toast({ title: "Error", description: "Please enter a valid email", variant: "destructive" });
      return;
    }
    
    if (invitedEmails.some(inv => inv.email === teamEmail)) {
      toast({ title: "Error", description: "Email already added", variant: "destructive" });
      return;
    }
    
    setInvitedEmails([...invitedEmails, { email: teamEmail, message: teamMessage }]);
    setTeamEmail("");
    setTeamMessage("");
    toast({ title: "Success", description: "Team member added!" });
  };

  const removeInvitedEmail = (email: string) => {
    setInvitedEmails(invitedEmails.filter((inv) => inv.email !== email));
  };

  const handleAddSecret = () => {
    if (!secretKey.trim() || !secretValue.trim()) {
      toast({ title: "Error", description: "Please fill in both key and value", variant: "destructive" });
      return;
    }
    
    setAddedSecrets([...addedSecrets, { key: secretKey, value: secretValue }]);
    setSecretKey("");
    setSecretValue("");
    toast({ title: "Success", description: "Secret added!" });
  };

  const removeSecret = (index: number) => {
    setAddedSecrets(addedSecrets.filter((_, i) => i !== index));
  };

  const handleFinish = async () => {
    setLoading(true);
    try {
      // Add secrets to project if any
      if (addedSecrets.length > 0 && createdProjectId) {
        for (const secret of addedSecrets) {
          await api.upsertSecret(createdProjectId, {
            key: secret.key,
            value: secret.value,
            env: "production",
          });
        }
      }
      
      // Send invitations to team members if any
      if (invitedEmails.length > 0 && createdOrgId) {
        const currentOrg = orgs.find(o => o.id === createdOrgId);
        for (const invitation of invitedEmails) {
          try {
            await api.sendInvitation({
              email: invitation.email,
              orgId: createdOrgId,
              orgName: currentOrg?.name || "Your Team",
              role: "member",
              message: invitation.message,
            });
          } catch (err) {
            console.error(`Failed to invite ${invitation.email}:`, err);
          }
        }
      }
      
      // Mark onboarding as complete
      await api.completeOnboarding();
      
      // Force refresh user data to get updated isNewUser status
      await refresh();
      
      // Refresh orgs to ensure they're loaded
      await refreshOrgs();
      
      // Small delay to ensure state is propagated
      await new Promise(resolve => setTimeout(resolve, 200));
      
      toast({ title: "Welcome!", description: "You're all set up and ready to go!" });
      setCurrentStep("complete");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleGoToDashboard = async () => {
    setLoading(true);
    try {
      // Force refresh user data before navigating
      await refresh();
      await refreshOrgs();
      
      // Force full page reload to ensure user state is updated from server
      window.location.href = "/dashboard";
    } catch (err: any) {
      console.error("Error navigating to dashboard:", err);
      toast({ title: "Error", description: "Failed to navigate to dashboard", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const stepVariants = {
    enter: (direction: number) => ({
      x: direction > 0 ? 50 : -50,
      opacity: 0,
      scale: 0.95,
    }),
    center: {
      x: 0,
      opacity: 1,
      scale: 1,
    },
    exit: (direction: number) => ({
      x: direction < 0 ? 50 : -50,
      opacity: 0,
      scale: 0.95,
    }),
  };

  const renderStep = () => {
    switch (currentStep) {
      case "welcome":
        return (
          <motion.div
            key="welcome"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8"
          >
            <div className="text-center space-y-6">
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.2, type: "spring" }}
                className="w-24 h-24 mx-auto rounded-3xl bg-gradient-to-br from-primary to-primary/60 flex items-center justify-center shadow-2xl shadow-primary/30"
              >
                <Sparkles className="w-12 h-12 text-white" />
              </motion.div>
              <div className="space-y-3">
                <h1 className="text-4xl md:text-5xl font-bold tracking-tight">
                  Welcome to <span className="text-primary">DenV</span>
                </h1>
                <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
                  Your secure infrastructure for managing environment variables and secrets across all your projects.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-4xl mx-auto">
              {[
                { icon: Shield, title: "End-to-End Encryption", desc: "AES-256 GCM encryption for all your secrets" },
                { icon: Zap, title: "Lightning Fast", desc: "CLI tools for instant secret injection" },
                { icon: Users, title: "Team Collaboration", desc: "Granular access control for your team" },
              ].map((feature, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.3 + i * 0.1 }}
                  className="p-6 rounded-2xl bg-muted/5 border border-border/50 hover:border-primary/30 transition-all group"
                >
                  <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                    <feature.icon className="w-6 h-6" />
                  </div>
                  <h3 className="font-bold mb-2">{feature.title}</h3>
                  <p className="text-sm text-muted-foreground">{feature.desc}</p>
                </motion.div>
              ))}
            </div>

            <div className="flex justify-center">
              <Button
                onClick={handleNext}
                size="lg"
                className="h-14 px-10 text-lg font-bold rounded-2xl shadow-lg hover:shadow-xl hover:scale-105 transition-all"
              >
                Get Started
                <ArrowRight className="ml-2 w-5 h-5" />
              </Button>
            </div>
          </motion.div>
        );

      case "view-invites":
        return (
          <motion.div
            key="view-invites"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-2xl mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/10 text-amber-500 flex items-center justify-center">
                <Mail className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Team Invitations</h2>
              <p className="text-muted-foreground">
                You have pending invitations to join teams. Accept one to get started, or skip to create your own team.
              </p>
            </div>

            <div className="space-y-4">
              {userInvites.map((invite) => (
                <Card key={invite.id} className="p-4 rounded-xl bg-muted/5 border border-border hover:border-amber-500/30 transition-all">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                        <Building2 className="w-5 h-5 text-primary" />
                      </div>
                      <div className="flex-1">
                      <div className="font-bold">{invite.org_name}</div>
                        <div className="text-sm text-muted-foreground">
                          Role: <span className="text-primary font-medium">{invite.role}</span>
                        </div>
                        <div className="text-xs text-muted-foreground/60 mt-1">
                          Invited by {invite.inviter_name} • Expires {new Date(invite.expires_at).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                    <Button
                      onClick={() => handleAcceptInviteFromList(invite)}
                      disabled={acceptingInviteId === invite.id || loading}
                      className="h-10 px-4 rounded-xl font-bold bg-amber-500 hover:bg-amber-600 text-white"
                    >
                      {acceptingInviteId === invite.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <>
                          Accept <ArrowRight className="ml-1 w-4 h-4" />
                        </>
                      )}
                    </Button>
                  </div>
                </Card>
              ))}
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleBack}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                <ChevronLeft className="mr-2 w-4 h-4" />
                Back
              </Button>
              <Button
                variant="ghost"
                onClick={handleSkip}
                className="h-12 px-6 rounded-xl font-bold"
              >
                Skip & Create Own
              </Button>
              <Button
                onClick={handleNext}
                disabled={loading}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                Continue
                <ChevronRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "create-org":
        return (
          <motion.div
            key="create-org"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <Building2 className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Create Your Team</h2>
              <p className="text-muted-foreground">
                An organization (team) is required to manage your projects and collaborate with others.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="org-name" className="text-sm font-bold uppercase tracking-wider">
                  Team Name
                </Label>
                <Input
                  id="org-name"
                  placeholder="e.g. Acme Engineering"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  className="h-12 rounded-xl text-base"
                  autoFocus
                />
              </div>
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleBack}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                <ChevronLeft className="mr-2 w-4 h-4" />
                Back
              </Button>
              <Button
                onClick={handleNext}
                disabled={loading || !orgName.trim()}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Continue"}
                <ChevronRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "invite-robot":
        return (
          <motion.div
            key="invite-robot"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <UserPlus className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Join a Team</h2>
              <p className="text-muted-foreground">
                You've been invited to join <span className="text-primary font-bold">{pendingInvitation?.orgName}</span>. Accept the invitation to collaborate with your team.
              </p>
            </div>

            <div className="space-y-4">
              <Card className="p-4 rounded-xl bg-muted/5 border border-primary/30">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-primary/20 flex items-center justify-center">
                    <UserPlus className="w-5 h-5 text-primary" />
                  </div>
                  <div className="flex-1">
                    <div className="font-bold">{pendingInvitation?.orgName}</div>
                    <div className="text-sm text-muted-foreground">Role: {pendingInvitation?.role}</div>
                  </div>
                </div>
              </Card>
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleSkip}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                Skip for Now
              </Button>
              <Button
                onClick={handleNext}
                disabled={loading}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Accept & Continue"}
                <ArrowRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "create-project":
        return (
          <motion.div
            key="create-project"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <LayoutGrid className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Create Your First Project</h2>
              <p className="text-muted-foreground">
                Projects are workspaces where you manage environment variables for your applications.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="project-name" className="text-sm font-bold uppercase tracking-wider">
                  Project Name
                </Label>
                <Input
                  id="project-name"
                  placeholder="e.g. Production API"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="h-12 rounded-xl text-base"
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="project-desc" className="text-sm font-bold uppercase tracking-wider">
                  Description
                </Label>
                <Input
                  id="project-desc"
                  placeholder="What does this project do?"
                  value={projectDescription}
                  onChange={(e) => setProjectDescription(e.target.value)}
                  className="h-12 rounded-xl"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="project-repo" className="text-sm font-bold uppercase tracking-wider">
                  GitHub Repository (Optional)
                </Label>
                <Input
                  id="project-repo"
                  placeholder="org/repo"
                  value={projectRepo}
                  onChange={(e) => setProjectRepo(e.target.value)}
                  className="h-12 rounded-xl font-mono text-sm"
                />
              </div>
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleBack}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                <ChevronLeft className="mr-2 w-4 h-4" />
                Back
              </Button>
              <Button
                onClick={handleNext}
                disabled={loading || !projectName.trim()}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Continue"}
                <ChevronRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "invite-team":
        return (
          <motion.div
            key="invite-team"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <Users className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Invite Your Team</h2>
              <p className="text-muted-foreground">
                Add team members to collaborate on your projects. You can skip this for now.
              </p>
            </div>

            <div className="space-y-4">
              <div className="flex gap-2">
                <Input
                  placeholder="colleague@example.com"
                  value={teamEmail}
                  onChange={(e) => setTeamEmail(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleInviteTeam()}
                  className="h-12 rounded-xl flex-1"
                  autoFocus
                />
                <Button onClick={handleInviteTeam} className="h-12 px-6 rounded-xl font-bold">
                  Add
                </Button>
              </div>
              <Textarea
                placeholder="Add a personal message (optional)..."
                value={teamMessage}
                onChange={(e) => setTeamMessage(e.target.value)}
                className="rounded-xl min-h-20 resize-none"
                rows={2}
              />

              {invitedEmails.length > 0 && (
                <div className="space-y-2">
                  {invitedEmails.map((invitation) => (
                    <div
                      key={invitation.email}
                      className="flex items-center justify-between p-3 rounded-xl bg-muted/5 border border-border/50"
                    >
                      <div className="flex-1 min-w-0">
                        <span className="text-sm block">{invitation.email}</span>
                        {invitation.message && (
                          <span className="text-xs text-muted-foreground italic block truncate">{invitation.message}</span>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => removeInvitedEmail(invitation.email)}
                        className="h-8 w-8 p-0 rounded-lg ml-2"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleBack}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                <ChevronLeft className="mr-2 w-4 h-4" />
                Back
              </Button>
              <Button
                variant="ghost"
                onClick={handleSkip}
                className="h-12 px-6 rounded-xl font-bold"
              >
                Skip
              </Button>
              <Button
                onClick={handleNext}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                Continue
                <ChevronRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "add-secret":
        return (
          <motion.div
            key="add-secret"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto"
          >
            <div className="text-center space-y-3">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                <Key className="w-8 h-8" />
              </div>
              <h2 className="text-3xl font-bold tracking-tight">Add Your First Secret</h2>
              <p className="text-muted-foreground">
                Add environment variables that your application needs. All secrets are encrypted.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="secret-key" className="text-sm font-bold uppercase tracking-wider">
                  Key
                </Label>
                <Input
                  id="secret-key"
                  placeholder="e.g. DATABASE_URL"
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  className="h-12 rounded-xl font-mono text-sm"
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="secret-value" className="text-sm font-bold uppercase tracking-wider">
                  Value
                </Label>
                <Input
                  id="secret-value"
                  type="password"
                  placeholder="••••••••••••"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  className="h-12 rounded-xl font-mono text-sm"
                />
              </div>
              <Button onClick={handleAddSecret} className="w-full h-12 rounded-xl font-bold">
                Add Secret
              </Button>

              {addedSecrets.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
                    Added Secrets
                  </Label>
                  {addedSecrets.map((secret, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between p-3 rounded-xl bg-muted/5 border border-border/50"
                    >
                      <div className="flex-1">
                        <div className="font-mono text-sm font-bold">{secret.key}</div>
                        <div className="font-mono text-xs text-muted-foreground">
                          {"•".repeat(Math.min(secret.value.length, 20))}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => removeSecret(i)}
                        className="h-8 w-8 p-0 rounded-lg"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-3">
              <Button
                variant="outline"
                onClick={handleBack}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                <ChevronLeft className="mr-2 w-4 h-4" />
                Back
              </Button>
              <Button
                variant="ghost"
                onClick={handleSkip}
                className="h-12 px-6 rounded-xl font-bold"
              >
                Skip
              </Button>
              <Button
                onClick={handleNext}
                disabled={loading}
                className="flex-1 h-12 rounded-xl font-bold"
              >
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Finish Setup"}
                <ChevronRight className="ml-2 w-4 h-4" />
              </Button>
            </div>
          </motion.div>
        );

      case "complete":
        return (
          <motion.div
            key="complete"
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            className="space-y-8 max-w-lg mx-auto text-center"
          >
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", delay: 0.2 }}
              className="w-24 h-24 mx-auto rounded-full bg-gradient-to-br from-green-500 to-emerald-600 flex items-center justify-center shadow-2xl shadow-green-500/30"
            >
              <Check className="w-12 h-12 text-white" />
            </motion.div>

            <div className="space-y-3">
              <h2 className="text-4xl font-bold tracking-tight">You're All Set!</h2>
              <p className="text-xl text-muted-foreground">
                Your DenV workspace is ready. Start managing your secrets securely.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <Card className="p-4 rounded-xl bg-muted/5 border border-border/50">
                <div className="text-2xl font-bold text-primary">{orgs.length}</div>
                <div className="text-sm text-muted-foreground">Teams</div>
              </Card>
              <Card className="p-4 rounded-xl bg-muted/5 border border-border/50">
                <div className="text-2xl font-bold text-primary">1</div>
                <div className="text-sm text-muted-foreground">Projects</div>
              </Card>
            </div>

            <Button
              onClick={handleGoToDashboard}
              size="lg"
              className="h-14 px-10 text-lg font-bold rounded-2xl shadow-lg hover:shadow-xl hover:scale-105 transition-all"
            >
              Go to Dashboard
              <ArrowRight className="ml-2 w-5 h-5" />
            </Button>
          </motion.div>
        );

      default:
        return null;
    }
  };

  if (checkingStatus) {
    return (
      <div className="min-h-svh bg-background flex flex-col items-center justify-center p-6 relative overflow-hidden">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-svh bg-background flex flex-col items-center justify-center p-6 relative overflow-hidden">
      {/* Background effects */}
      <div className="absolute top-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-primary/30 to-transparent" />
      <div className="absolute top-[20%] left-1/2 -translate-x-1/2 w-96 h-96 bg-primary/10 blur-[150px] rounded-full pointer-events-none opacity-50" />

      <div className="w-full max-w-4xl z-10">
        {/* Progress bar */}
        {currentStep !== "complete" && (
          <div className="mb-8">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                {steps.slice(0, currentStepIndex + 1).map((step, i) => (
                  <div key={step.key} className="flex items-center">
                    <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold">
                      <step.icon className="w-4 h-4" />
                    </div>
                    {i < currentStepIndex && <div className="w-8 h-0.5 bg-primary" />}
                  </div>
                ))}
              </div>
              <span className="text-sm font-bold text-muted-foreground">
                Step {currentStepIndex + 1} of {steps.length}
              </span>
            </div>
            <Progress value={progress} className="h-2" />
          </div>
        )}

        {/* Step content */}
        <AnimatePresence mode="wait" initial={false}>
          {renderStep()}
        </AnimatePresence>
      </div>
    </div>
  );
}
