import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { 
  KeyRound, Plus as PlusIcon, Eye as EyeIcon, EyeOff as EyeOffIcon, Copy as CopyIcon, Trash2 as TrashIcon, Pencil,
  Loader2, ShieldCheck, Terminal, Search as SearchIcon, Users,
  Settings2, FileText, ShieldQuestion, User as UserIcon,
  Globe, Download, Clock, Activity, History, ArrowRightLeft, ArrowRight, UserPlus, Calendar,
  FileUp, ShieldAlert, XCircle, Check, X, ClipboardCheck
} from 'lucide-react';
import { generateRandomHex, encryptSymmetric, decryptSymmetric, encryptAsymmetric, decryptAsymmetricWithKey } from '../lib/crypto';
import { Switch } from '@/components/ui/switch';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { useAuth } from '../context/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useOrg } from '../context/OrgContext';
import { Pagination, usePagination } from '../components/Pagination';
import CliSetupTab from '../components/CliSetupTab';
import SecretRotationPanel from '../components/SecretRotationPanel';

export default function ProjectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { currentOrg, currentOrgRole } = useOrg();
  const { toast } = useToast();
  
  const [project, setProject] = useState<any>(null);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [env, setEnv] = useState('dev');
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('secrets');
  const [projectMembers, setProjectMembers] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);

  // Cursor-based pagination for secrets
  const [secretsCursor, setSecretsCursor] = useState<string | null>(null);
  const [secretsHasMore, setSecretsHasMore] = useState(false);
  const [secretsLoadingMore, setSecretsLoadingMore] = useState(false);
  const [secretsLimit] = useState(50);
  
  // Pagination for audit logs
  const { page: auditPage, pageSize: auditPageSize, setPage: setAuditPage, setPageSize: setAuditPageSize, reset: resetAuditPage } = usePagination({ initialPageSize: 50 });

  // HIGH-01 / HIGH-02 FIX: Derive a reliable ownership flag used to gate
  // privileged UI controls (visibility switch, delete button) so that non-owners
  // never see interactive controls for operations the server will reject.
  const isProjectOwnerOrAdmin = currentOrgRole === 'owner' || currentOrgRole === 'admin' || !!user?.isAdmin;
  
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<any>(null);
  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [orgMembers, setOrgMembers] = useState<any[]>([]);
  const [accessPresets, setAccessPresets] = useState<any[]>([]);
  
  const [newSecret, setNewSecret] = useState({ key: '', value: '', environment: 'dev', can_view: true, isPersonal: false, type: 'env' });
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  
  const [isClearanceOpen, setIsClearanceOpen] = useState(false);
  const [clearanceMember, setClearanceMember] = useState<any>(null);
  const [clearanceEnvs, setClearanceEnvs] = useState<string[]>([]);
  const [clearancePreset, setClearancePreset] = useState('');
  const [clearanceTTL, setClearanceTTL] = useState('');
  const [updatingClearance, setUpdatingClearance] = useState(false);
  
  const [operationStatus, setOperationStatus] = useState<string | null>(null);

  // Advanced feature states
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkCanView, setBulkCanView] = useState(true);
  
  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncForm, setSyncForm] = useState({ from: 'dev', to: 'staging' });

  const [isWebhookOpen, setIsWebhookOpen] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [savingWebhook, setSavingWebhook] = useState(false);

  const [userQuery, setUserQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({ name: '', description: '', github_repo: '', offlineEnabled: false });

  // Secret version history, expiration, and audit states
  const [isVersionsOpen, setIsVersionsOpen] = useState(false);
  const [selectedSecretForVersions, setSelectedSecretForVersions] = useState<any>(null);
  const [secretVersions, setSecretVersions] = useState<any[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const [isExpirationOpen, setIsExpirationOpen] = useState(false);
  const [selectedSecretForExpiration, setSelectedSecretForExpiration] = useState<any>(null);
  const [expirationForm, setExpirationForm] = useState({ expires_at: '' });
  const [expirationSaving, setExpirationSaving] = useState(false);

  const [isAccessLogsOpen, setIsAccessLogsOpen] = useState(false);
  const [selectedSecretForAccessLogs, setSelectedSecretForAccessLogs] = useState<any>(null);
  const [secretAccessLogs, setSecretAccessLogs] = useState<any[]>([]);
  const [accessLogsLoading, setAccessLogsLoading] = useState(false);

  // IP Allowlist states
  const [isIPAllowlistOpen, setIsIPAllowlistOpen] = useState(false);
  const [ipAllowlist, setIPAllowlist] = useState<any[]>([]);
  const [ipAllowlistLoading, setIPAllowlistLoading] = useState(false);
  const [newIPForm, setNewIPForm] = useState({ ip_address: '', ip_range: '', description: '' });
  const [addingIP, setAddingIP] = useState(false);

  // Secret Access Requests (Approvals) states
  const [accessRequests, setAccessRequests] = useState<any[]>([]);
  const [accessRequestsLoading, setAccessRequestsLoading] = useState(false);
  const [accessDuration] = useState('1h');
  const [processingRequest, setProcessingRequest] = useState(false);

  // Secret Templates states
  const [secretTemplates, setSecretTemplates] = useState<any[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [isTemplateDialogOpen, setIsTemplateDialogOpen] = useState(false);
  const [newTemplateForm, setNewTemplateForm] = useState({ name: '', description: '', template_data: {} });
  const [creatingTemplate, setCreatingTemplate] = useState(false);

  // Access Reviews states
  const [accessReviews, setAccessReviews] = useState<any[]>([]);
  const [accessReviewsLoading, setAccessReviewsLoading] = useState(false);
  const [isReviewDialogOpen, setIsReviewDialogOpen] = useState(false);
  const [newReviewForm, setNewReviewForm] = useState({ name: '', description: '', reviewType: 'quarterly' });
  const [creatingReview, setCreatingReview] = useState(false);

  useEffect(() => {
    if (id) {
      loadData();
    }
  }, [id, env, secretsCursor, secretsLimit]);

  // Reset secrets cursor when env changes
  useEffect(() => {
    setSecretsCursor(null);
    setSecretsHasMore(false);
  }, [env]);  

  // Reset audit page when tab changes to audit
  useEffect(() => {
    if (activeTab === 'audit') {
      resetAuditPage();
    }
  }, [activeTab]);

  // Load IP allowlist when tab changes to ip-allowlist
  useEffect(() => {
    if (activeTab === 'ip-allowlist' && id) {
      loadIPAllowlist();
    }
  }, [activeTab, id]);

  // Load access requests when tab changes to access-requests
  useEffect(() => {
    if (activeTab === 'access-requests' && id) {
      loadAccessRequests();
    }
  }, [activeTab, id]);

  // Load secret templates when tab changes to templates
  useEffect(() => {
    if (activeTab === 'templates' && id) {
      loadSecretTemplates();
    }
  }, [activeTab, id]);

  // Load access reviews when tab changes to access-reviews
  useEffect(() => {
    if (activeTab === 'access-reviews' && id) {
      loadAccessReviews();
    }
  }, [activeTab, id]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const pData = await api.getProject(id!) as any;
      setProject(pData.project);
      setSettingsForm({
        name: pData.project.name,
        description: pData.project.description || '',
        github_repo: pData.project.github_repo || '',
        offlineEnabled: pData.project.offlineEnabled ?? pData.project.offline_enabled ?? false,
      });
      setProjectMembers(pData.members || []);
      const sData = await api.listSecrets(id!, env, { cursor: secretsCursor ?? undefined, limit: secretsLimit }) as any;
      setSecretsHasMore(sData.hasMore ?? false);
      
      const decryptedSecrets = await Promise.all((sData.secrets || []).map(async (s: any) => {
        if (s.hasSecretGrants && s.encryptedSecretKey && user?.privateKey) {
          try {
            const secretKeyHex = await decryptAsymmetricWithKey(user.privateKey, s.encryptedSecretKey);
            s.value = await decryptSymmetric(s.encryptedValue, secretKeyHex);
          } catch (e) {
            s.value = "DECRYPTION_ERROR";
          }
        } else if (!s.hasSecretGrants && s.value) {
          // Legacy server-decrypted
        } else if (!s.value && s.encryptedValue) {
          s.value = "NO_ACCESS";
        }
        return s;
      }));
      setSecrets(decryptedSecrets);

      const isOrgAdmin = currentOrgRole === 'owner' || currentOrgRole === 'admin' || user?.isAdmin;

      if (isOrgAdmin && currentOrg) {
        const uData = await api.getOrg(currentOrg.id);
        setOrgMembers(uData.members || []);
        const preData = await api.listPresets();
        setAccessPresets(preData.presets || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [id, env, secretsCursor, secretsLimit, user, currentOrg, currentOrgRole]);

  const handleSearch = async (q: string) => {
    setUserQuery(q);
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    setIsSearching(true);
    try {
      const data = await api.searchUsers(q);
      setSearchResults(data.users || []);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSearching(false);
    }
  };

  const loadMoreSecrets = async () => {
    if (secretsLoadingMore || !secretsHasMore || !id) return;
    setSecretsLoadingMore(true);
    try {
      const sData = await api.listSecrets(id, env, { cursor: secretsCursor ?? undefined, limit: secretsLimit }) as any;
      const newSecrets = sData.secrets || [];
      const decryptedSecrets = await Promise.all(newSecrets.map(async (s: any) => {
        if (s.hasSecretGrants && s.encryptedSecretKey && user?.privateKey) {
          try {
            const secretKeyHex = await decryptAsymmetricWithKey(user.privateKey, s.encryptedSecretKey);
            s.value = await decryptSymmetric(s.encryptedValue, secretKeyHex);
          } catch (e) {
            s.value = "DECRYPTION_ERROR";
          }
        } else if (!s.value && s.encryptedValue) {
          s.value = "NO_ACCESS";
        }
        return s;
      }));
      setSecrets(prev => [...prev, ...decryptedSecrets]);
      setSecretsHasMore(sData.hasMore ?? false);
      setSecretsCursor(sData.nextCursor);
    } catch (err) {
      console.error(err);
    } finally {
      setSecretsLoadingMore(false);
    }
  };

  const loadAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const offset = (auditPage - 1) * auditPageSize;
      const data = await api.request('GET', `/audit-logs?projectId=${id}&limit=${auditPageSize}&offset=${offset}`);
      setAuditLogs(data.logs || []);
      setAuditTotal(data.total ?? (data.logs?.length ?? 0));
    } catch (err) {
      console.error(err);
    } finally {
      setAuditLoading(false);
    }
  }, [id, auditPage, auditPageSize]);

  useEffect(() => {
    if (activeTab === 'audit') {
      loadAuditLogs();
    }
  }, [activeTab, id, auditPage, auditPageSize]);

  const handleAddProjectMember = async (userId: string, environments: string[], presetName?: string, expiresAt?: string | null) => {
    try {
      setOperationStatus("Preparing E2EE keys...");
      let encryptedProjectKeyForNewUser: string | undefined;
      let secretGrants: any[] = [];
      const currentUserMember = projectMembers.find(m => m.id === user?.id);
      const targetUser = orgMembers.find(m => m.id === userId);
      
      if (user?.privateKey && targetUser?.publicKey) {
        if (currentUserMember?.encryptedProjectKey) {
          try {
            setOperationStatus("Decrypting project master key...");
            const projectMasterKey = await decryptAsymmetricWithKey(user.privateKey, currentUserMember.encryptedProjectKey);
            encryptedProjectKeyForNewUser = await encryptAsymmetric(targetUser.publicKey, projectMasterKey);
          } catch (e) {
            console.warn("Failed to derive E2EE master key for new member");
          }
        }
        
        for (const e of environments) {
          try {
            setOperationStatus(`Fetching existing secrets for ${e}...`);
            // Paginate through ALL secrets using cursor-based pagination
            let cursor: string | undefined = undefined;
            const PAGE_SIZE = 200;
            while (true) {
              const sData = await api.listSecrets(id!, e, { cursor, limit: PAGE_SIZE }) as any;
              const pageSecrets: any[] = sData.secrets || [];
              for (const s of pageSecrets) {
                if (s.hasSecretGrants && s.encryptedSecretKey) {
                  try {
                    const secretKeyHex = await decryptAsymmetricWithKey(user.privateKey, s.encryptedSecretKey);
                    const encryptedSecretKeyForNewUser = await encryptAsymmetric(targetUser.publicKey, secretKeyHex);
                    secretGrants.push({
                      secretId: s.id,
                      encryptedSecretKey: encryptedSecretKeyForNewUser,
                      canRead: true,
                      canWrite: true
                    });
                  } catch (err) {
                    console.warn(`Failed to derive key for secret ${s.id}`);
                  }
                }
              }
              // Stop if no more pages
              if (!sData.hasMore) break;
              cursor = sData.nextCursor;
            }
          } catch (err) {
            console.warn(`Failed to list secrets for env ${e}`);
          }
        }
      }

      setOperationStatus("Finalizing member access...");
      await api.addProjectMember(id!, { 
        userId, 
        environments, 
        presetName, 
        expiresAt,
        encryptedProjectKey: encryptedProjectKeyForNewUser,
        secretGrants
      });
      await loadData();
      toast({ title: "Member Added" });
    } catch (err) {
      console.error(err);
    } finally {
      setOperationStatus(null);
    }
  };

  const handleRemoveProjectMember = async (userId: string) => {
    if (!confirm('Remove member from project?')) return;
    try {
      await api.removeProjectMember(id!, userId);
      await loadData();
    } catch (err) {
      console.error(err);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setOperationStatus("Generating E2EE keys...");
    try {
      const secretKey = await generateRandomHex(32);
      const encryptedValue = await encryptSymmetric(newSecret.value, secretKey);
      
      setOperationStatus("Encrypting grants for members...");
      const secretKeyGrants = await Promise.all(projectMembers.map(async (m) => {
        if (!m.publicKey) return null;
        const encryptedSecretKey = await encryptAsymmetric(m.publicKey, secretKey);
        return {
          userId: m.id,
          encryptedSecretKey,
          canRead: true,
          canWrite: true
        };
      }));
      
      setOperationStatus("Saving secret...");
      await api.upsertSecret(id!, { 
        ...newSecret, 
        value: undefined,
        encryptedValue, 
        secretKeyGrants: secretKeyGrants.filter(Boolean),
        environment: env 
      });
      await loadData();
      setIsAddOpen(false);
      setNewSecret({ key: '', value: '', environment: 'dev', can_view: true, isPersonal: false, type: 'env' });
      toast({ title: "Secret Saved" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
      setOperationStatus(null);
    }
  };

  const handleEdit = (secret: any) => {
    setEditingSecret({ ...secret });
    setIsEditOpen(true);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setOperationStatus("Generating E2EE keys...");
    try {
      // WEB-TRUST-03 FIX: Guard against saving sentinel values.
      // If the client couldn't decrypt the secret (no grant), value is set to
      // 'DECRYPTION_ERROR' or 'NO_ACCESS'. Saving that string would corrupt the secret.
      const sentinels = ['DECRYPTION_ERROR', 'NO_ACCESS', ''];
      if (!editingSecret.value || sentinels.includes(editingSecret.value)) {
        throw new Error("Cannot save: you do not have decryption access to this secret. Change the value before saving.");
      }
      const secretKey = await generateRandomHex(32);
      const encryptedValue = await encryptSymmetric(editingSecret.value, secretKey);
      
      setOperationStatus("Encrypting grants for members...");
      const secretKeyGrants = await Promise.all(projectMembers.map(async (m) => {
        if (!m.publicKey) return null;
        const encryptedSecretKey = await encryptAsymmetric(m.publicKey, secretKey);
        return {
          userId: m.id,
          encryptedSecretKey,
          canRead: true,
          canWrite: true
        };
      }));

      setOperationStatus("Saving secret...");
      await api.upsertSecret(id!, { 
        ...editingSecret, 
        value: undefined,
        encryptedValue,
        secretKeyGrants: secretKeyGrants.filter(Boolean),
        environment: env 
      });
      await loadData();
      setIsEditOpen(false);
      setEditingSecret(null);
      toast({ title: "Secret Updated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
      setOperationStatus(null);
    }
  };

  const handleUpdateVisibility = async (secretId: string, canView: boolean) => {
    try {
      await api.updateSecretVisibility(id!, secretId, canView);
      await loadData();
      toast({ title: "Visibility Updated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkSaving(true);
    setOperationStatus("Processing bulk import...");
    try {
      const lines = bulkText.split('\n');
      const parsed = await Promise.all(lines.map(async (l) => {
        const match = l.trim().match(/^([^=]+)=(.*)$/);
        if (match) {
          let val = match[2].trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          
          const secretKey = await generateRandomHex(32);
          const encryptedValue = await encryptSymmetric(val, secretKey);
          
          const secretKeyGrants = await Promise.all(projectMembers.map(async (m) => {
            if (!m.publicKey) return null;
            const encryptedSecretKey = await encryptAsymmetric(m.publicKey, secretKey);
            return { userId: m.id, encryptedSecretKey, canRead: true, canWrite: true };
          }));
          
          return { 
            key: match[1].trim(), 
            encryptedValue, 
            secretKeyGrants: secretKeyGrants.filter(Boolean),
            can_view: bulkCanView 
          };
        }
        return null;
      }));

      const validSecrets = parsed.filter(Boolean);
      if (!validSecrets.length) throw new Error("No valid KEY=VALUE pairs found.");
      
      setOperationStatus("Uploading to server...");
      await api.bulkUpsertSecrets(id!, { environment: env, secrets: validSecrets });
      await loadData();
      setIsBulkOpen(false);
      setBulkText('');
      toast({ title: "Bulk Import Successful" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setBulkSaving(false);
      setOperationStatus(null);
    }
  };

  const handleSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncLoading(true);
    try {
      await api.request('POST', `/projects/${id}/secrets/sync`, { fromEnv: syncForm.from, toEnv: syncForm.to });
      await loadData();
      setIsSyncOpen(false);
      toast({ title: "Sync Complete" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSyncLoading(false);
    }
  };

  const handleUpdateSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.updateProject(id!, settingsForm);
      await loadData();
      setIsSettingsOpen(false);
      toast({ title: "Project Updated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  const handleDeleteProject = async () => {
    const isOwner = currentOrgRole === 'owner' || user?.isAdmin;
    if (!isOwner) {
       toast({ title: "Access Denied", description: "Only organization owners can delete projects.", variant: "destructive" });
       return;
    }
    if (!confirm('DELETE PROJECT: This will purge all secrets and members. This cannot be undone.')) return;
    try {
      await api.deleteProject(id!);
      navigate('/dashboard');
      toast({ title: "Project Deleted" });
    } catch (err) {
      console.error(err);
    }
  };

  const handleRotateProjectSecrets = async () => {
    if (!confirm("Are you sure you want to rotate ALL secrets? This will generate brand new E2EE keys for every secret and re-encrypt them. This cannot be undone.")) return;
    setOperationStatus("Rotating project keys...");
    try {
      // Rotate every secret the user has access to
      for (const secret of secrets) {
        if (!secret.secretKey) continue; // Can't rotate if we can't read it
        const newSecretKey = await generateRandomHex(32);
        const encryptedValue = await encryptSymmetric(secret.value, newSecretKey);
        const secretKeyGrants = await Promise.all(projectMembers.map(async (m) => {
          if (!m.publicKey) return null;
          const encryptedSecretKey = await encryptAsymmetric(m.publicKey, newSecretKey);
          return { userId: m.id, encryptedSecretKey, canRead: true, canWrite: true };
        }));

        await api.upsertSecret(id!, {
          key: secret.key,
          environment: secret.environment,
          encryptedValue,
          secretKeyGrants: secretKeyGrants.filter(Boolean),
          type: secret.type,
          can_view: secret.canView,
          isPersonal: secret.isPersonal
        });
      }
      await loadData();
      setIsSettingsOpen(false);
      toast({ title: "Keys Rotated Successfully" });
    } catch (err: any) {
      toast({ title: "Rotation Failed", description: err.message, variant: "destructive" });
    } finally {
      setOperationStatus(null);
    }
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWebhook(true);
    try {
      await api.request('POST', `/projects/${id}/webhooks`, { url: webhookUrl });
      setIsWebhookOpen(false);
      setWebhookUrl('');
      toast({ title: "Webhook Configured" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleDelete = async (sid: string) => {
    if (!confirm('Delete this secret?')) return;
    try {
      await api.deleteSecret(id!, sid);
      await loadData();
      toast({ title: "Secret Deleted" });
    } catch (err) {
      console.error(err);
    }
  };

  const handleUpdateClearance = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdatingClearance(true);
    try {
      await handleAddProjectMember(clearanceMember.id, clearanceEnvs, clearancePreset, clearanceTTL || null);
      setIsClearanceOpen(false);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setUpdatingClearance(false);
    }
  };

  const downloadAsset = (secret: any) => {
    const blob = new Blob([secret.value], { type: secret.metadata?.mime || 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = secret.metadata?.filename || secret.key;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const toggleReveal = (sid: string) => {
    setRevealed(prev => ({ ...prev, [sid]: !prev[sid] }));
  };

  const copyToClipboard = (val: string) => {
    navigator.clipboard.writeText(val);
    toast({ title: "Copied to Clipboard" });
  };

  // Secret version history handlers
  const handleLoadVersions = async (secret: any) => {
    setSelectedSecretForVersions(secret);
    setVersionsLoading(true);
    setIsVersionsOpen(true);
    try {
      const data = await api.getSecretVersions(id!, secret.id);
      setSecretVersions(data.versions || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setVersionsLoading(false);
    }
  };

  const handleRollback = async (versionNumber: number) => {
    if (!selectedSecretForVersions) return;
    if (!confirm(`Rollback secret '${selectedSecretForVersions.key}' to version ${versionNumber}? This cannot be undone.`)) return;
    try {
      await api.rollbackSecret(id!, selectedSecretForVersions.id, versionNumber);
      await loadData();
      setIsVersionsOpen(false);
      toast({ title: "Secret Rolled Back" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  // Secret expiration handlers
  const handleOpenExpiration = (secret: any) => {
    setSelectedSecretForExpiration(secret);
    setExpirationForm({ expires_at: secret.expiresAt ? new Date(secret.expiresAt).toISOString().slice(0, 16) : '' });
    setIsExpirationOpen(true);
  };

  const handleSetExpiration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSecretForExpiration) return;
    setExpirationSaving(true);
    try {
      const expiresAt = expirationForm.expires_at ? new Date(expirationForm.expires_at).toISOString() : null;
      await api.setSecretExpiration(id!, selectedSecretForExpiration.id, expiresAt);
      await loadData();
      setIsExpirationOpen(false);
      toast({ title: "Expiration Updated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setExpirationSaving(false);
    }
  };

  // Secret access logs handlers
  const handleLoadAccessLogs = async (secret: any) => {
    setSelectedSecretForAccessLogs(secret);
    setAccessLogsLoading(true);
    setIsAccessLogsOpen(true);
    try {
      const data = await api.getSecretAccessLogs(id!, secret.id);
      setSecretAccessLogs(data.logs || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setAccessLogsLoading(false);
    }
  };

  // IP Allowlist handlers
  const loadIPAllowlist = async () => {
    setIPAllowlistLoading(true);
    try {
      const data = await api.listIPAllowlist(id!);
      setIPAllowlist(data.entries || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setIPAllowlistLoading(false);
    }
  };

  const handleAddIP = async () => {
    setAddingIP(true);
    try {
      await api.addIPToAllowlist(id!, newIPForm);
      toast({ title: "IP Added", description: "IP address added to allowlist" });
      setNewIPForm({ ip_address: '', ip_range: '', description: '' });
      setIsIPAllowlistOpen(false);
      await loadIPAllowlist();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setAddingIP(false);
    }
  };

  const handleRemoveIP = async (entryId: string) => {
    if (!confirm('Remove this IP from allowlist?')) return;
    try {
      await api.removeIPFromAllowlist(id!, entryId);
      toast({ title: "IP Removed", description: "IP address removed from allowlist" });
      await loadIPAllowlist();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  // Access Requests handlers
  const loadAccessRequests = async () => {
    setAccessRequestsLoading(true);
    try {
      const data = await api.listSecretAccessRequests(id!);
      setAccessRequests(data.requests || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setAccessRequestsLoading(false);
    }
  };

  const handleApproveRequest = async (requestId: string, grantJIT: boolean = false) => {
    setProcessingRequest(true);
    try {
      await api.approveSecretAccessRequest(id!, requestId, "", grantJIT ? accessDuration : undefined);
      toast({ title: "Request Approved", description: grantJIT ? `Access granted for ${accessDuration}` : "Access granted" });
      await loadAccessRequests();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setProcessingRequest(false);
    }
  };

  const handleDenyRequest = async (requestId: string) => {
    setProcessingRequest(true);
    try {
      await api.denySecretAccessRequest(id!, requestId, "");
      toast({ title: "Request Denied", description: "Access request has been denied" });
      await loadAccessRequests();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setProcessingRequest(false);
    }
  };

  // Secret Templates handlers
  const loadSecretTemplates = async () => {
    setTemplatesLoading(true);
    try {
      const data = await api.listSecretTemplates(id!);
      setSecretTemplates(data.templates || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setTemplatesLoading(false);
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingTemplate(true);
    try {
      await api.createSecretTemplate(id!, newTemplateForm);
      toast({ title: "Template Created", description: "Secret template created successfully" });
      setIsTemplateDialogOpen(false);
      setNewTemplateForm({ name: '', description: '', template_data: {} });
      await loadSecretTemplates();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setCreatingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    if (!confirm('Delete this template?')) return;
    try {
      await api.deleteSecretTemplate(id!, templateId);
      toast({ title: "Template Deleted", description: "Secret template deleted" });
      await loadSecretTemplates();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  // Access Reviews handlers
  const loadAccessReviews = async () => {
    setAccessReviewsLoading(true);
    try {
      const data = await api.listAccessReviews(id!);
      setAccessReviews(data.reviews || []);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setAccessReviewsLoading(false);
    }
  };

  const handleCreateReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingReview(true);
    try {
      await api.createAccessReview(id!, newReviewForm);
      toast({ title: "Review Created", description: "Access review created successfully" });
      setIsReviewDialogOpen(false);
      setNewReviewForm({ name: '', description: '', reviewType: 'quarterly' });
      await loadAccessReviews();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setCreatingReview(false);
    }
  };

  const handleCompleteReview = async (reviewId: string) => {
    try {
      await api.completeAccessReview(id!, reviewId, {}, "");
      toast({ title: "Review Completed", description: "Access review has been completed" });
      await loadAccessReviews();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  };

  const filteredSecrets = secrets.filter(s => s.key.toLowerCase().includes(search.toLowerCase()));

  if (loading && !project) return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="animate-spin text-primary size-10" />
    </div>
  );

  return (
    <div className="space-y-8 pb-20">
      <div className="rounded-2xl border border-border bg-card p-6 shadow-[0_2px_8px_-2px_rgba(0,0,0,0.02)] md:p-8">
        <div className="flex flex-col gap-6">
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-primary/80">
              <Terminal className="size-3.5" />
              <span>Project Overview</span>
            </div>
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                 <h2 className="text-2xl font-bold tracking-tight text-foreground md:text-3xl">{project?.name}</h2>
                 <Button variant="ghost" size="icon" onClick={() => setIsSettingsOpen(true)} className="rounded-full h-8 w-8 hover:bg-muted opacity-40 hover:opacity-100">
                    <Settings2 size={16} />
                 </Button>
              </div>
              <p className="text-muted-foreground text-sm max-w-xl leading-relaxed italic">
                 {project?.description || "No description provided."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 pt-2">
              <div className="flex items-center gap-2 rounded-xl border border-primary/20 bg-primary/5 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-primary shadow-sm">
                <KeyRound className="size-4" />
                <span>Project Key</span>
                <span className="font-mono text-xs lowercase tracking-normal text-primary/80 ml-2">{project?.project_key}</span>
                <button onClick={() => copyToClipboard(project?.project_key)} className="rounded-full p-1.5 transition-colors hover:bg-primary/10">
                  <CopyIcon className="size-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/20 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-muted-foreground shadow-sm">
                <Users className="size-4" />
                <span>{projectMembers.length} team members</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="h-auto justify-start gap-2 rounded-xl border border-border bg-muted/10 p-1 mb-2 flex flex-wrap">
          <TabsTrigger value="secrets" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Secrets</TabsTrigger>
          <TabsTrigger value="rotation" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Rotation</TabsTrigger>
          <TabsTrigger value="audit" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Audit Logs</TabsTrigger>
          <TabsTrigger value="team" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Team</TabsTrigger>
          <TabsTrigger value="ip-allowlist" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">IP Allowlist</TabsTrigger>
          <TabsTrigger value="access-requests" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Access Requests</TabsTrigger>
          <TabsTrigger value="templates" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Templates</TabsTrigger>
          <TabsTrigger value="access-reviews" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">Access Reviews</TabsTrigger>
          <TabsTrigger value="cli-setup" className="rounded-lg px-6 py-2.5 font-bold text-sm uppercase tracking-widest">CLI Setup</TabsTrigger>
        </TabsList>
      </Tabs>

      {activeTab === 'secrets' ? (
        <div className="space-y-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between bg-card rounded-2xl border border-border p-4 shadow-sm">
             <Tabs value={env} onValueChange={setEnv} className="w-full lg:w-auto">
               <TabsList className="grid h-auto w-full grid-cols-3 rounded-xl border border-border bg-muted/30 p-1 lg:w-auto lg:min-w-[320px]">
                 <TabsTrigger value="dev" className="rounded-lg px-4 py-2 font-bold text-sm uppercase tracking-widest transition-all">Dev</TabsTrigger>
                 <TabsTrigger value="staging" className="rounded-lg px-4 py-2 font-bold text-sm uppercase tracking-widest transition-all">Staging</TabsTrigger>
                 <TabsTrigger value="prod" className="rounded-lg px-4 py-2 font-bold text-sm uppercase tracking-widest transition-all">Prod</TabsTrigger>
               </TabsList>
             </Tabs>
             {(currentOrgRole === 'owner' || currentOrgRole === 'admin' || user?.isAdmin) && (
               <div className="flex flex-wrap gap-3 lg:justify-end">
                 <Button onClick={() => setIsAddOpen(true)} className="h-10 rounded-xl px-5 font-bold shadow-sm group text-sm">
                   <PlusIcon className="mr-2 size-4 group-hover:rotate-90 transition-transform" /> Add Secret
                 </Button>
                 <Button onClick={() => setIsBulkOpen(true)} variant="outline" className="h-10 rounded-xl px-5 font-bold text-sm bg-background border-border hover:bg-muted/50">
                   <FileUp className="mr-2 size-4 text-muted-foreground" /> Bulk Import
                 </Button>
                 <Button onClick={() => setIsSyncOpen(true)} variant="outline" className="h-10 rounded-xl px-5 font-bold text-sm bg-background border-border hover:bg-muted/50">
                   <ArrowRightLeft className="mr-2 size-4 text-muted-foreground" /> Sync Env
                 </Button>
               </div>
             )}
          </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
         <Card className="p-6 rounded-2xl bg-card border-border flex items-center justify-between group shadow-[0_2px_8px_-2px_rgba(0,0,0,0.02)] transition-shadow hover:shadow-md">
            <div>
               <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1.5">Active Secrets</p>
               <h4 className="text-3xl font-bold tracking-tight">{secrets.length}</h4>
            </div>
            <div className="h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center transition-transform group-hover:scale-105">
               <ShieldCheck className="size-6" />
            </div>
         </Card>
         <Card className="p-6 rounded-2xl bg-card border-border flex items-center justify-between group shadow-[0_2px_8px_-2px_rgba(0,0,0,0.02)] transition-shadow hover:shadow-md">
            <div>
               <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1.5">Project Wide</p>
               <h4 className="text-3xl font-bold tracking-tight">{secrets.filter(s => !s.isPersonal).length}</h4>
            </div>
             <div className="h-12 w-12 rounded-xl bg-blue-500/10 text-blue-500 flex items-center justify-center transition-transform group-hover:scale-105">
                <Globe className="size-6" />
             </div>
         </Card>
         <Card className="p-6 rounded-2xl bg-card border-border flex items-center justify-between group shadow-[0_2px_8px_-2px_rgba(0,0,0,0.02)] transition-shadow hover:shadow-md">
            <div>
               <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1.5">My Personal</p>
               <h4 className="text-3xl font-bold tracking-tight">{secrets.filter(s => s.isPersonal).length}</h4>
            </div>
            <div className="h-12 w-12 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center transition-transform group-hover:scale-105">
               <UserIcon className="size-6" />
            </div>
         </Card>
      </div>

      <Card className="rounded-2xl bg-card border-border shadow-[0_2px_8px_-2px_rgba(0,0,0,0.02)] overflow-hidden">
        <div className="px-6 py-4 border-b border-border flex flex-col md:flex-row justify-between items-center gap-3 bg-muted/5">
           <div className="relative w-full md:max-w-md group">
              <SearchIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground/50 group-focus-within:text-primary transition-colors" />
              <Input 
                 placeholder="Search secrets..." 
                 className="pl-9 h-10 rounded-xl bg-background border-border text-sm shadow-sm"
                 value={search}
                 onChange={e => setSearch(e.target.value)}
              />
           </div>
        </div>

        <div className="overflow-x-auto scrollbar-none">
          <Table>
            <TableHeader className="bg-muted/10">
              <TableRow className="border-border hover:bg-transparent">
                <TableHead className="w-[30%] py-4 pl-12 text-xs uppercase tracking-widest font-bold text-muted-foreground/60">Variable Name</TableHead>
                <TableHead className="w-[40%] text-xs uppercase tracking-widest font-bold text-muted-foreground/60">Value</TableHead>
                <TableHead className="w-[15%] text-xs uppercase tracking-widest font-bold text-muted-foreground/60">Show in UI</TableHead>
                <TableHead className="w-[15%] text-right pr-12 text-xs uppercase tracking-widest font-bold text-muted-foreground/60">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                [1,2,3].map(i => (
                  <TableRow key={i} className="border-border animate-pulse">
                    <TableCell className="pl-12 py-8"><div className="h-10 w-48 bg-muted/40 rounded-xl" /></TableCell>
                    <TableCell><div className="h-10 w-80 bg-muted/40 rounded-xl" /></TableCell>
                    <TableCell><div className="h-6 w-12 bg-muted/40 rounded-full" /></TableCell>
                    <TableCell className="pr-12 text-right"><div className="h-10 w-10 bg-muted/40 rounded-xl ml-auto" /></TableCell>
                  </TableRow>
                ))
              ) : filteredSecrets.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="h-80 text-center">
                     <div className="flex flex-col items-center justify-center opacity-30">
                        <ShieldQuestion size={64} className="mb-6 text-primary" />
                        <p className="font-bold text-2xl tracking-tight italic">No secrets found.</p>
                     </div>
                  </TableCell>
                </TableRow>
              ) : filteredSecrets.map(secret => (
                <TableRow key={secret.id} className="border-border group hover:bg-primary/1">
                  <TableCell className="pl-6 py-3">
                     <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-2.5">
                           <div className={`h-8 w-8 rounded-lg flex items-center justify-center border ${
                              secret.type === 'file' ? 'bg-blue-500/10 text-blue-500 border-blue-500/20' :
                              'bg-primary/5 text-primary border-primary/20'
                           }`}>
                              {secret.type === 'file' ? <FileText size={16} /> : <KeyRound size={16} />}
                           </div>
                           <div className="font-mono text-sm font-bold text-foreground bg-background px-3 py-1.5 rounded-lg border border-border inline-block shadow-inner transition-all">
                              {secret.key}
                           </div>
                           {secret.isPersonal && (
                              <TooltipProvider>
                                 <Tooltip>
                                    <TooltipTrigger>
                                       <div className="bg-amber-500/10 text-amber-600 border border-amber-500/20 p-1.5 rounded-lg">
                                          <UserIcon size={12} />
                                       </div>
                                    </TooltipTrigger>
                                    <TooltipContent className="rounded-lg border-border font-bold text-sm">Personal Variable</TooltipContent>
                                 </Tooltip>
                              </TooltipProvider>
                           )}
                        </div>
                        {secret.type === 'file' && (
                           <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground/50 ml-1.5 flex items-center gap-1.5">
                              <ShieldCheck size={10} className="text-emerald-500" />
                              {secret.metadata?.filename} 
                           </div>
                        )}
                      </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                     <div className="flex items-center gap-3">
                        <div className={`px-4 py-2 rounded-lg border transition-all truncate max-w-sm font-bold shadow-inner ${revealed[secret.id] ? 'bg-background border-primary/30 text-foreground' : 'bg-muted/30 border-border text-muted-foreground/20'}`}>
                           {revealed[secret.id] ? (secret.canView ? (secret.type === 'file' ? '•••• ENCRYPTED ••••' : secret.value) : 'RESTRICTED') : '••••••••••••••••••••••••'}
                        </div>
                        {secret.canView && (
                           <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all transform scale-95 group-hover:scale-100">
                              <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg border border-transparent hover:border-border shadow-sm" onClick={() => toggleReveal(secret.id)}>
                                 {revealed[secret.id] ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                              </Button>
                              {secret.type === 'file' ? (
                                 <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg border border-transparent hover:border-border shadow-sm" onClick={() => downloadAsset(secret)}>
                                    <Download size={14} />
                                 </Button>
                              ) : (
                                 <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg border border-transparent hover:border-border shadow-sm" onClick={(e) => { e.stopPropagation(); copyToClipboard(secret.value); }}>
                                    <CopyIcon size={14} />
                                 </Button>
                              )}
                           </div>
                        )}
                     </div>
                  </TableCell>
                  <TableCell>
                     {/* HIGH-01 FIX: Only project owners/admins can change visibility.
                         Regular members see a read-only badge — showing them an interactive
                         switch that silently fails creates confusion and a false sense of control. */}
                     {isProjectOwnerOrAdmin ? (
                       <Switch
                         checked={secret.canView}
                         onCheckedChange={(val) => handleUpdateVisibility(secret.id, val)}
                         className="data-[state=checked]:bg-emerald-500"
                       />
                     ) : (
                       <Badge
                         variant="outline"
                         className={`text-xs font-bold uppercase tracking-widest ${secret.canView ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600' : 'border-destructive/30 bg-destructive/10 text-destructive'}`}
                       >
                         {secret.canView ? 'Visible' : 'Restricted'}
                       </Badge>
                     )}
                  </TableCell>
                  <TableCell className="text-right pr-6">
                     <div className="flex justify-end gap-1.5">
                         {/* HIGH-02 FIX: Only show Edit if the user has write access to this secret.
                             Rendering Edit for can_write=false secrets causes a confusing
                             DECRYPTION_ERROR when the dialog opens with no grant. */}
                         {secret.canWrite !== false && (
                           <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-primary hover:bg-primary/5 transition-all opacity-0 group-hover:opacity-100" onClick={() => handleEdit(secret)}>
                              <Pencil size={14} />
                           </Button>
                         )}
                         {/* HIGH-02 FIX: Only owners/admins can delete shared secrets.
                             Members can delete their own personal secrets (is_personal=true).
                             This mirrors the server-side deleteSecret access control. */}
                         {(isProjectOwnerOrAdmin || secret.isPersonal) && (
                           <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-destructive hover:bg-destructive/5 transition-all opacity-0 group-hover:opacity-100" onClick={() => handleDelete(secret.id)}>
                              <TrashIcon size={16} />
                           </Button>
                         )}
                         <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-primary hover:bg-primary/5 transition-all opacity-0 group-hover:opacity-100" onClick={() => handleLoadVersions(secret)} title="Version History">
                            <History size={14} />
                         </Button>
                         {isProjectOwnerOrAdmin && (
                           <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-amber-500 hover:bg-amber-500/5 transition-all opacity-0 group-hover:opacity-100" onClick={() => handleOpenExpiration(secret)} title="Set Expiration">
                              <Calendar size={14} />
                           </Button>
                         )}
                         <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-blue-500 hover:bg-blue-500/5 transition-all opacity-0 group-hover:opacity-100" onClick={() => handleLoadAccessLogs(secret)} title="Access Logs">
                            <Activity size={14} />
                         </Button>
                     </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {/* Secrets pagination - cursor-based */}
        {secretsHasMore && (
          <div className="px-6 py-3 border-t border-border bg-muted/5">
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                onClick={loadMoreSecrets}
                disabled={secretsLoadingMore}
                className="w-full"
              >
                {secretsLoadingMore ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Loading more...
                  </>
                ) : (
                  'Load More Secrets'
                )}
              </Button>
            </div>
          </div>
        )}
      </Card>
        </div>
      ) : activeTab === 'rotation' ? (
        <SecretRotationPanel projectId={id || ''} />
      ) : activeTab === 'audit' ? (
        <div className="space-y-6">
           <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden p-6 relative">
              <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
                <div className="space-y-2">
                   <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shadow-sm">
                      <History className="size-5" />
                   </div>
                   <h3 className="text-2xl font-bold tracking-tight">Audit Logs</h3>
                   <p className="text-muted-foreground text-sm italic max-w-xl">Activity log for configuration changes and access events.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                   <Button variant="outline" onClick={() => navigate('/audit-logs', { state: { projectId: id } })} className="rounded-lg h-9 px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all group text-xs">
                      Full Dashboard <ArrowRightLeft className="size-3.5 ml-2 group-hover:rotate-90 transition-transform" />
                   </Button>
                   <Button variant="outline" onClick={loadAuditLogs} disabled={auditLoading} className="rounded-lg h-9 px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all text-xs">
                      {auditLoading ? <Loader2 className="animate-spin size-4 mr-2" /> : <Activity className="size-4 mr-2" />} Refresh
                   </Button>
                </div>
              </div>

              <div className="relative">
                <div className="absolute left-10 top-0 bottom-0 w-px bg-border rounded-full" />
                <div className="space-y-8 relative">
                   {auditLogs.map((log) => (
                     <div key={log.id} className="flex gap-6 group">
                        <div className="relative z-10 pt-1">
                           <div className={`h-12 w-12 rounded-xl flex items-center justify-center border transition-all shadow-sm ${
                             log.action === 'secret_read' ? 'bg-amber-500/10 border-amber-500/30 text-amber-500' :
                             log.action.includes('write') ? 'bg-primary/10 border-primary/30 text-primary' :
                             'bg-muted/20 border-border text-muted-foreground'
                           }`}>
                              {log.action === 'secret_read' ? <EyeIcon size={20} /> : 
                               log.action.includes('write') ? <ShieldCheck size={20} /> :
                               <Terminal size={20} />}
                           </div>
                        </div>
                        <div className="flex-1 pb-6 border-b border-border last:border-0">
                           <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-2">
                              <div>
                                 <h4 className="font-bold text-base uppercase tracking-tight">{log.action.replace(/_/g, ' ')}</h4>
                                 <div className="flex items-center gap-2 text-muted-foreground font-medium mt-1">
                                    <span className="text-foreground font-bold text-xs">{log.actorName || 'System'}</span>
                                 </div>
                              </div>
                              <div className="text-right">
                                 <div className="text-xs font-bold text-foreground">
                                    {new Date(log.createdAt).toLocaleDateString()}
                                 </div>
                                 <div className="text-sm text-primary font-mono font-bold">{new Date(log.createdAt).toLocaleTimeString()}</div>
                              </div>
                           </div>
                           {log.metadata && (
                              <div className="mt-4 p-4 rounded-xl bg-muted/5 border border-border grid grid-cols-1 md:grid-cols-2 gap-4 shadow-inner">
                                 <div className="space-y-1">
                                    <span className="text-xs opacity-40 uppercase font-bold tracking-widest block">Variable</span>
                                    <div className="text-foreground font-bold text-xs bg-background p-2 rounded-lg border border-border inline-block min-w-37.5 font-mono">
                                       {log.metadata.key || "General Config"}
                                    </div>
                                 </div>
                                 <div className="space-y-1">
                                    <span className="text-xs opacity-40 uppercase font-bold tracking-widest block">Env</span>
                                    <Badge variant="outline" className="text-primary font-bold text-sm px-3 py-1 rounded-lg border-primary/20 bg-primary/5 uppercase">
                                       {log.metadata.env || "dev"}
                                    </Badge>
                                 </div>
                              </div>
                           )}
                        </div>
                     </div>
                   ))}
                </div>
              </div>

              {/* Audit logs pagination */}
              {auditTotal > auditPageSize && (
                <div className="mt-4 pt-4 border-t border-border">
                  <Pagination
                    page={auditPage}
                    total={auditTotal}
                    pageSize={auditPageSize}
                    onPageChange={setAuditPage}
                    onPageSizeChange={setAuditPageSize}
                    pageSizeOptions={[25, 50, 100]}
                    loading={auditLoading}
                  />
                </div>
              )}
           </Card>
        </div>
      ) : activeTab === 'ip-allowlist' ? (
        <div className="space-y-6">
          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden p-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
              <div className="space-y-2">
                <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shadow-sm">
                  <ShieldCheck className="size-5" />
                </div>
                <h3 className="text-2xl font-bold tracking-tight">IP Allowlist</h3>
                <p className="text-muted-foreground text-sm italic max-w-xl">Manage which IP addresses can access this project's API.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => loadIPAllowlist()} disabled={ipAllowlistLoading} variant="outline" className="rounded-lg h-9 px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all text-xs">
                  {ipAllowlistLoading ? <Loader2 className="animate-spin size-4 mr-2" /> : <History className="size-4 mr-2" />} Refresh
                </Button>
                <Button onClick={() => setIsIPAllowlistOpen(true)} className="rounded-lg h-9 px-4 font-bold transition-all text-xs">
                  <PlusIcon className="size-4 mr-2" /> Add IP
                </Button>
              </div>
            </div>

            {ipAllowlistLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="font-bold text-xs uppercase tracking-widest">IP Address</TableHead>
                    <TableHead className="font-bold text-xs uppercase tracking-widest">CIDR Range</TableHead>
                    <TableHead className="font-bold text-xs uppercase tracking-widest">Description</TableHead>
                    <TableHead className="font-bold text-xs uppercase tracking-widest">Added By</TableHead>
                    <TableHead className="font-bold text-xs uppercase tracking-widest text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ipAllowlist.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                        No IP addresses in allowlist. Add one to restrict API access.
                      </TableCell>
                    </TableRow>
                  ) : (
                    ipAllowlist.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="font-mono text-sm">{entry.ip_address}</TableCell>
                        <TableCell className="font-mono text-sm">{entry.ip_range || '-'}</TableCell>
                        <TableCell className="text-sm">{entry.description || '-'}</TableCell>
                        <TableCell className="text-sm">{entry.created_by}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleRemoveIP(entry.id)}
                            className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                          >
                            <TrashIcon size={16} />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
          </Card>
        </div>
      ) : activeTab === 'access-requests' ? (
        <div className="space-y-6">
          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden p-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <ShieldQuestion className="size-5" />
                  </div>
                  <h3 className="text-2xl font-bold tracking-tight">Access Requests</h3>
                </div>
                <p className="text-muted-foreground text-sm italic max-w-xl">Review and approve secret access requests from team members.</p>
              </div>
              <Button onClick={() => loadAccessRequests()} disabled={accessRequestsLoading} variant="outline" className="h-9 rounded-lg px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all text-xs">
                {accessRequestsLoading ? <Loader2 className="animate-spin size-4 mr-2" /> : <History className="size-4 mr-2" />} Refresh
              </Button>
            </div>

            {accessRequestsLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : accessRequests.length === 0 ? (
              <div className="text-center py-10 opacity-50">
                <ShieldQuestion className="size-12 mx-auto mb-4 text-muted-foreground/30" />
                <p className="text-sm font-bold uppercase tracking-widest italic">No pending access requests</p>
              </div>
            ) : (
              <div className="space-y-3">
                {accessRequests.map((req) => (
                  <div key={req.id} className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/5 hover:bg-muted/10 transition-all">
                    <div className="flex items-center gap-4">
                      <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold text-sm">
                        {req.requester_name?.charAt(0) || '?'}
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-bold">{req.requester_name || req.requester_email}</div>
                        <div className="text-xs text-muted-foreground">
                          {req.environment} {req.branch ? `(${req.branch})` : ''} • {new Date(req.requested_at).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge className={`rounded-md px-2 py-0.5 font-bold text-[8px] uppercase tracking-widest ${req.status === 'pending' ? 'bg-amber-500/10 text-amber-600' : req.status === 'approved' ? 'bg-green-500/10 text-green-600' : 'bg-red-500/10 text-red-600'}`}>
                        {req.status}
                      </Badge>
                      {req.status === 'pending' && isProjectOwnerOrAdmin && (
                        <>
                          <Button size="sm" variant="outline" className="h-8 rounded-lg" disabled={processingRequest} onClick={() => handleApproveRequest(req.id, false)}>
                            <Check className="size-4 mr-1" /> Approve
                          </Button>
                          <Button size="sm" variant="outline" className="h-8 rounded-lg" disabled={processingRequest} onClick={() => handleDenyRequest(req.id)}>
                            <X className="size-4 mr-1" /> Deny
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : activeTab === 'templates' ? (
        <div className="space-y-6">
          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden p-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <FileText className="size-5" />
                  </div>
                  <h3 className="text-2xl font-bold tracking-tight">Secret Templates</h3>
                </div>
                <p className="text-muted-foreground text-sm italic max-w-xl">Pre-defined templates for common secret types.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => loadSecretTemplates()} disabled={templatesLoading} variant="outline" className="h-9 rounded-lg px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all text-xs">
                  {templatesLoading ? <Loader2 className="animate-spin size-4 mr-2" /> : <History className="size-4 mr-2" />} Refresh
                </Button>
                <Button onClick={() => setIsTemplateDialogOpen(true)} className="h-9 rounded-lg px-4 font-bold transition-all text-xs">
                  <PlusIcon className="size-4 mr-2" /> Add Template
                </Button>
              </div>
            </div>

            {templatesLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : secretTemplates.length === 0 ? (
              <div className="text-center py-10 opacity-50">
                <FileText className="size-12 mx-auto mb-4 text-muted-foreground/30" />
                <p className="text-sm font-bold uppercase tracking-widest italic">No templates created yet</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {secretTemplates.map((template) => (
                  <div key={template.id} className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/5 hover:bg-muted/10 transition-all">
                    <div className="space-y-1">
                      <div className="text-sm font-bold">{template.name}</div>
                      <div className="text-xs text-muted-foreground">{template.description || 'No description'}</div>
                    </div>
                    <Button size="icon" variant="ghost" className="h-8 w-8 rounded-lg text-muted-foreground/30 hover:text-destructive" onClick={() => handleDeleteTemplate(template.id)}>
                      <TrashIcon size={16} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : activeTab === 'access-reviews' ? (
        <div className="space-y-6">
          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden p-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4">
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <ClipboardCheck className="size-5" />
                  </div>
                  <h3 className="text-2xl font-bold tracking-tight">Access Reviews</h3>
                </div>
                <p className="text-muted-foreground text-sm italic max-w-xl">Periodic access certification and review campaigns.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => loadAccessReviews()} disabled={accessReviewsLoading} variant="outline" className="h-9 rounded-lg px-4 border-border bg-background hover:bg-muted/80 font-bold transition-all text-xs">
                  {accessReviewsLoading ? <Loader2 className="animate-spin size-4 mr-2" /> : <History className="size-4 mr-2" />} Refresh
                </Button>
                <Button onClick={() => setIsReviewDialogOpen(true)} className="h-9 rounded-lg px-4 font-bold transition-all text-xs">
                  <PlusIcon className="size-4 mr-2" /> Create Review
                </Button>
              </div>
            </div>

            {accessReviewsLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : accessReviews.length === 0 ? (
              <div className="text-center py-10 opacity-50">
                <ClipboardCheck className="size-12 mx-auto mb-4 text-muted-foreground/30" />
                <p className="text-sm font-bold uppercase tracking-widest italic">No access reviews created yet</p>
              </div>
            ) : (
              <div className="space-y-3">
                {accessReviews.map((review) => (
                  <div key={review.id} className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/5 hover:bg-muted/10 transition-all">
                    <div className="space-y-1">
                      <div className="text-sm font-bold">{review.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {review.review_type} • Created {new Date(review.created_at).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge className={`rounded-md px-2 py-0.5 font-bold text-[8px] uppercase tracking-widest ${review.status === 'completed' ? 'bg-green-500/10 text-green-600' : 'bg-amber-500/10 text-amber-600'}`}>
                        {review.status}
                      </Badge>
                      {review.status === 'pending' && isProjectOwnerOrAdmin && (
                        <Button size="sm" variant="outline" className="h-8 rounded-lg" onClick={() => handleCompleteReview(review.id)}>
                          <Check className="size-4 mr-1" /> Complete
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : activeTab === 'cli-setup' ? (
        <CliSetupTab project={project} projectId={id || ''} />
      ) : (
         <div className="space-y-6">
          <Card className="overflow-hidden rounded-xl border-border bg-card p-6 shadow-sm md:p-8">
            <div className="mb-8 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <Users className="size-5" />
                  </div>
                  <h3 className="text-2xl font-bold tracking-tight">Team Members</h3>
                </div>
              </div>
              <Button onClick={() => setIsAddMemberOpen(true)} className="h-9 rounded-lg px-4 font-bold text-sm shadow-sm group">
                <PlusIcon className="mr-1.5 size-4 group-hover:rotate-90 transition-transform" /> Add Member
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {projectMembers.map(m => {
                const isExpired = m.expires_at && new Date(m.expires_at) < new Date();
                return (
                  <div
                    key={m.id}
                    className={`rounded-xl border p-5 transition-all hover:shadow-sm relative overflow-hidden ${
                      isExpired ? 'border-destructive/20 bg-destructive/2 opacity-60' : 'border-border bg-background/60 hover:border-primary/20'
                    }`}
                  >
                    <div className="flex flex-col gap-5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 font-bold text-base text-primary border border-primary/10 shadow-sm">
                            {m.name.charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold tracking-tight text-foreground">{m.name}</div>
                            <div className="truncate text-sm font-mono text-muted-foreground/60 italic mt-0.5">{m.email}</div>
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1.5">
                           <Badge className={`rounded-md px-2 py-0.5 font-bold text-[8px] uppercase tracking-widest ${m.role === 'admin' ? 'bg-amber-500/10 text-amber-600' : 'bg-blue-500/10 text-blue-600'}`}>
                              {m.role}
                           </Badge>
                           {m.preset_name && (
                              <div className="text-[8px] font-bold uppercase tracking-widest text-muted-foreground/40 flex items-center gap-1">
                                 <ShieldCheck size={9} /> {m.preset_name}
                              </div>
                           )}
                        </div>
                      </div>

                      <div className="space-y-3">
                        <div className="flex justify-between items-center">
                           <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground/60 ml-0.5">
                             Access Matrix
                           </div>
                           {m.expires_at && (
                              <TooltipProvider>
                                 <Tooltip>
                                    <TooltipTrigger className="flex items-center gap-1 text-xs font-bold text-amber-600 uppercase tracking-tighter bg-amber-500/5 px-2 py-0.5 rounded border border-amber-500/10">
                                       <Clock size={9} /> 
                                       {isExpired ? 'EXPIRED' : `TTL: ${new Date(m.expires_at).toLocaleDateString()}`}
                                    </TooltipTrigger>
                                    <TooltipContent className="font-bold text-sm">Auto-revocation active.</TooltipContent>
                                 </Tooltip>
                              </TooltipProvider>
                           )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {['dev', 'staging', 'prod'].map(level => (
                            <div
                              key={level}
                              className={`rounded-lg border px-3 py-1 text-xs font-bold uppercase tracking-widest transition-all ${
                                m.environments?.includes(level)
                                  ? 'border-primary/30 bg-primary/10 text-primary'
                                  : 'border-border/10 bg-muted/5 text-muted-foreground/30 opacity-60'
                              }`}
                            >
                              {level}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="pt-4 border-t border-border flex items-center justify-between">
                        <div className="flex gap-1.5">
                           <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-lg border border-border bg-background hover:bg-primary/5 hover:text-primary transition-all"
                              onClick={() => {
                                setClearanceMember(m);
                                setClearanceEnvs(m.environments || []);
                                setClearancePreset(m.preset_name || '');
                                setClearanceTTL(m.expires_at ? new Date(m.expires_at).toISOString().split('T')[0] : '');
                                setIsClearanceOpen(true);
                              }}
                            >
                              <Settings2 size={14} />
                           </Button>
                           <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-lg border border-border bg-background hover:bg-destructive/5 hover:text-destructive transition-all"
                              onClick={() => handleRemoveProjectMember(m.id)}
                            >
                              <TrashIcon size={14} />
                           </Button>
                        </div>
                        <ArrowRight className="size-4 text-muted-foreground/20 group-hover:text-primary group-hover:translate-x-1 transition-all" />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {/* Advanced Feature Dialogs */}
      
      <Dialog open={isBulkOpen} onOpenChange={setIsBulkOpen}>
        <DialogContent className="sm:max-w-162.5 rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8 pb-6">
            <DialogHeader className="mb-8">
              <div className="h-14 w-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-6 shadow-sm">
                <FileUp size={36} />
              </div>
              <DialogTitle className="text-2xl font-bold tracking-tight">Bulk Import</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground mt-2">
                Paste an entire <span className="font-mono text-xs font-bold bg-muted/80 px-2 py-1 rounded">.env</span> file into the <span className="text-primary font-bold uppercase">{env}</span> environment.
              </DialogDescription>
            </DialogHeader>
            <form id="bulk-form" onSubmit={handleBulkImport} className="space-y-6">
              <div className="space-y-3">
                <Label htmlFor="bulk-text" className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">Environment Data (KEY=VALUE)</Label>
                <Textarea id="bulk-text" placeholder="DB_URL=postgres://...&#10;API_KEY=sk_test_..." className="min-h-65 rounded-lg bg-background border-border px-4 py-4 focus:bg-background font-mono text-sm" value={bulkText} onChange={e => setBulkText(e.target.value)} required />
              </div>
               <div className="flex items-center justify-between p-4 rounded-xl bg-muted/10 border border-border">
                  <Label className="text-sm font-bold">Apply "Show in UI" to all keys</Label>
                  <Switch checked={bulkCanView} onCheckedChange={setBulkCanView} />
               </div>
            </form>
          </div>
          <DialogFooter className="p-8 pt-6 bg-muted/5 border-t border-border/10">
            <Button form="bulk-form" type="submit" disabled={bulkSaving} className="w-full h-12 rounded-lg text-base font-bold shadow-sm">
              {bulkSaving ? <Loader2 className="animate-spin" /> : `Import Variables`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isSyncOpen} onOpenChange={setIsSyncOpen}>
        <DialogContent className="sm:max-w-125 rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8 pb-6">
            <DialogHeader className="mb-10">
              <div className="h-14 w-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-6 shadow-sm">
                <ArrowRightLeft size={36} />
              </div>
              <DialogTitle className="text-2xl font-bold tracking-tight">Sync Environments</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground mt-2">
                Copy all shared variables from one environment to another.
              </DialogDescription>
            </DialogHeader>
            <form id="sync-form" onSubmit={handleSync} className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-3">
                  <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">Source</Label>
                  <select className="w-full h-11 rounded-lg bg-background border border-border px-4 font-bold text-sm outline-none" value={syncForm.from} onChange={e => setSyncForm(p => ({ ...p, from: e.target.value }))}>
                    <option value="dev">Development</option><option value="staging">Staging</option><option value="prod">Production</option>
                  </select>
                </div>
                <div className="space-y-3">
                  <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">Target</Label>
                  <select className="w-full h-11 rounded-lg bg-background border border-border px-4 font-bold text-sm outline-none" value={syncForm.to} onChange={e => setSyncForm(p => ({ ...p, to: e.target.value }))}>
                    <option value="dev">Development</option><option value="staging">Staging</option><option value="prod">Production</option>
                  </select>
                </div>
              </div>
               <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/20 flex gap-4">
                   <ShieldAlert className="text-amber-500 size-6 shrink-0 mt-1" />
                   <p className="text-xs text-amber-600 font-bold leading-relaxed uppercase tracking-tight italic">
                     This will overwrite variables with the same name in the target environment.
                   </p>
               </div>
            </form>
          </div>
          <DialogFooter className="p-8 pt-6 bg-muted/5 border-t border-border/10">
            <Button form="sync-form" type="submit" disabled={syncLoading} className="w-full h-12 rounded-lg text-base font-bold shadow-sm">
              {syncLoading ? <Loader2 className="animate-spin" /> : "Start Sync"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isSettingsOpen} onOpenChange={setIsSettingsOpen}>
        <DialogContent className="sm:max-w-120 rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6 pb-4">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <Settings2 size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Project Settings</DialogTitle>
            </DialogHeader>
            <form id="settings-form" onSubmit={handleUpdateSettings} className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Project Name</Label>
                <Input className="h-9 rounded-lg bg-muted/30 border-border px-4 font-bold text-sm" value={settingsForm.name} onChange={e => setSettingsForm({ ...settingsForm, name: e.target.value })} required />
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Description</Label>
                <Input className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm" value={settingsForm.description} onChange={e => setSettingsForm({ ...settingsForm, description: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">GitHub Repository</Label>
                <Input className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm" value={settingsForm.github_repo} onChange={e => setSettingsForm({ ...settingsForm, github_repo: e.target.value })} />
              </div>
              <div className="flex items-center justify-between p-4 rounded-xl bg-muted/10 border border-border">
                <div>
                  <div className="text-sm font-bold uppercase tracking-widest text-muted-foreground mb-1">Offline Secret Cache</div>
                  <p className="text-xs text-muted-foreground">Allow this project to retain encrypted secrets locally for offline CLI workflows.</p>
                </div>
                <Switch checked={settingsForm.offlineEnabled} onCheckedChange={(checked) => setSettingsForm({ ...settingsForm, offlineEnabled: checked })} />
              </div>
              <div className="p-4 rounded-xl bg-primary/5 border border-primary/10">
                 <h4 className="text-sm font-bold uppercase tracking-widest text-primary mb-3 flex items-center gap-2"><Activity size={12} /> Security Webhooks</h4>
                 <Button type="button" variant="outline" className="w-full rounded-lg border-primary/20 bg-background text-primary font-bold h-9 text-xs" onClick={() => { setIsSettingsOpen(false); setIsWebhookOpen(true); }}>
                    Configure Webhooks
                 </Button>
              </div>
              <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/10">
                 <h4 className="text-sm font-bold uppercase tracking-widest text-amber-500 mb-2 flex items-center gap-2"><KeyRound size={12} /> Key Rotation</h4>
                 <p className="text-xs text-amber-600/70 mb-3 font-medium">Re-encrypt all project secrets with new AES-256-GCM keys. Ensures forward secrecy.</p>
                 <Button type="button" variant="outline" className="w-full rounded-lg border-amber-500/20 bg-amber-500/10 text-amber-600 font-bold h-9 text-xs" onClick={handleRotateProjectSecrets} disabled={!!operationStatus}>
                    {operationStatus === "Rotating project keys..." ? <Loader2 className="animate-spin size-4" /> : "Rotate Secret Keys"}
                 </Button>
              </div>

              <div className="p-5 rounded-xl bg-destructive/5 border border-destructive/20 shadow-inner">
                  <h4 className="text-sm font-bold text-destructive flex items-center gap-2 mb-1"><XCircle size={14} /> Danger Zone</h4>
                  <p className="text-sm text-destructive/70 mb-4 font-medium italic">Purge secrets and members.</p>
                  <Button type="button" variant="destructive" className="w-full h-9 rounded-lg font-bold text-xs" onClick={handleDeleteProject}>Delete Project</Button>
              </div>
            </form>
          </div>
          <DialogFooter className="p-6 pt-4 bg-muted/5 border-t border-border/10">
            <Button form="settings-form" type="submit" className="w-full h-10 rounded-lg text-sm font-bold shadow-sm">Update Settings</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isWebhookOpen} onOpenChange={setIsWebhookOpen}>
        <DialogContent className="sm:max-w-120 rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6 pb-4">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <ShieldAlert size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Security Webhooks</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1">
                Receive real-time alerts for secret access events.
              </DialogDescription>
            </DialogHeader>
            <form id="webhook-form" onSubmit={handleAddWebhook} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="w-url" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Webhook URL</Label>
                <Input id="w-url" placeholder="https://hooks.slack.com/..." className="h-9 rounded-lg bg-muted/30 border-border px-4 font-mono text-xs" value={webhookUrl} onChange={e => setWebhookUrl(e.target.value)} required />
              </div>
            </form>
          </div>
          <DialogFooter className="p-6 pt-4 bg-muted/5 border-t border-border/10">
            <Button form="webhook-form" type="submit" disabled={savingWebhook} className="w-full h-10 rounded-lg text-sm font-bold shadow-sm">
              {savingWebhook ? <Loader2 className="animate-spin size-4" /> : "Save Webhook"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="sm:max-w-110 rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6 pb-4">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <PlusIcon size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Add Secret</DialogTitle>
            </DialogHeader>
            <form id="secret-form" onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="s-key" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Variable Name</Label>
                <Input id="s-key" className="h-9 rounded-lg bg-muted/30 border-border px-4 focus:bg-background font-mono font-bold text-sm uppercase" value={newSecret.key} onChange={e => setNewSecret(p => ({ ...p, key: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '_') }))} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s-val" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Value</Label>
                <Input id="s-val" type="password" className="h-9 rounded-lg bg-muted/30 border-border px-4 focus:bg-background font-mono text-sm" value={newSecret.value} onChange={e => setNewSecret(p => ({ ...p, value: e.target.value }))} required />
              </div>
              <div className="grid grid-cols-1 gap-2.5">
                 <div className="flex items-center justify-between p-4 rounded-xl bg-muted/20 border border-border">
                    <Label className="text-sm font-bold tracking-tight">Show in Browser</Label>
                    <Switch checked={newSecret.can_view} onCheckedChange={(val) => setNewSecret(p => ({ ...p, can_view: val }))} />
                 </div>
                 <div className="flex items-center justify-between p-4 rounded-xl bg-amber-500/5 border border-amber-500/20">
                    <Label className="text-sm font-bold tracking-tight text-amber-600">Personal Only</Label>
                    <Switch checked={newSecret.isPersonal} onCheckedChange={(val) => setNewSecret(p => ({ ...p, isPersonal: val }))} />
                 </div>
              </div>
            </form>
          </div>
          <DialogFooter className="p-6 pt-4 bg-muted/5 border-t border-border/10">
            <Button form="secret-form" type="submit" disabled={saving} className="w-full h-10 rounded-lg text-sm font-bold shadow-sm relative overflow-hidden transition-all">
              {saving ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="animate-spin size-4" /> 
                  <span>{operationStatus || "Creating..."}</span>
                </div>
              ) : (
                "Create Secret"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="sm:max-w-110 rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6 pb-4">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <Pencil size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Edit Secret</DialogTitle>
            </DialogHeader>
            {editingSecret && (
              <form id="edit-secret-form" onSubmit={handleUpdate} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-s-key" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Variable Name</Label>
                  <Input id="edit-s-key" className="h-9 rounded-lg bg-muted/60 border-border px-4 focus:bg-background font-mono font-bold text-sm uppercase opacity-70" value={editingSecret.key} disabled />
                  <p className="text-[10px] text-muted-foreground italic ml-1.5">Renaming keys is not supported yet to prevent system breakage.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-s-val" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">New Value</Label>
                  <Input id="edit-s-val" type="password" placeholder="Leave blank to keep current value" className="h-9 rounded-lg bg-muted/30 border-border px-4 focus:bg-background font-mono text-sm" value={editingSecret.value} onChange={e => setEditingSecret((p: any) => ({ ...p, value: e.target.value }))} />
                </div>
                <div className="grid grid-cols-1 gap-2.5">
                  <div className="flex items-center justify-between p-4 rounded-xl bg-muted/20 border border-border">
                      <Label className="text-sm font-bold tracking-tight">Show in Browser</Label>
                      <Switch checked={editingSecret.can_view} onCheckedChange={(val) => setEditingSecret((p: any) => ({ ...p, can_view: val }))} />
                  </div>
                </div>
              </form>
            )}
          </div>
          <DialogFooter className="p-6 pt-4 bg-muted/5 border-t border-border/10">
            <Button form="edit-secret-form" type="submit" disabled={saving} className="w-full h-10 rounded-lg text-sm font-bold shadow-sm relative overflow-hidden transition-all">
              {saving ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="animate-spin size-4" /> 
                  <span>{operationStatus || "Updating..."}</span>
                </div>
              ) : (
                "Update Secret"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isClearanceOpen} onOpenChange={setIsClearanceOpen}>
        <DialogContent className="sm:max-w-110 rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6 pb-4">
            <DialogHeader className="mb-6">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <ShieldCheck size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Edit Access Matrix</DialogTitle>
            </DialogHeader>
            <form id="clearance-form" onSubmit={handleUpdateClearance} className="space-y-5">
              <div className="space-y-3">
                 {['dev', 'staging', 'prod'].map(cluster => {
                  const isChecked = clearanceEnvs.includes(cluster);
                  return (
                    <div key={cluster} className={`flex items-center justify-between p-4 rounded-xl border transition-all shadow-sm ${isChecked ? 'bg-primary/3 border-primary/20' : 'bg-muted/5 border-border opacity-60 hover:opacity-100'}`}>
                      <div className="flex items-center gap-4">
                         <div className={`h-10 w-10 rounded-lg flex items-center justify-center font-bold text-sm uppercase transition-all ${isChecked ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-muted text-muted-foreground'}`}>{cluster.charAt(0)}</div>
                         <div className="font-bold text-sm uppercase tracking-widest">{cluster} Environment</div>
                      </div>
                      <Switch 
                        checked={isChecked} 
                        onCheckedChange={(checked) => {
                          setClearanceEnvs(prev => 
                            checked ? [...prev, cluster] : prev.filter(e => e !== cluster)
                          );
                        }} 
                      />
                    </div>
                  );
                })}
              </div>
               <div className="space-y-2">
                  <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground/50 ml-1">Access Expiration (TTL)</Label>
                  <Input type="date" className="h-9 rounded-lg bg-muted/10 border-border font-mono text-xs" value={clearanceTTL} onChange={e => setClearanceTTL(e.target.value)} />
               </div>
            </form>
          </div>
          <DialogFooter className="p-6 pt-4 bg-muted/5 border-t border-border/10">
            <Button form="clearance-form" type="submit" disabled={updatingClearance || !!operationStatus} className="w-full h-10 rounded-lg text-sm font-bold shadow-sm relative overflow-hidden transition-all">
              {updatingClearance || operationStatus ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="animate-spin size-4" /> 
                  <span>{operationStatus || "Applying..."}</span>
                </div>
              ) : (
                "Apply Changes"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isAddMemberOpen} onOpenChange={setIsAddMemberOpen}>
        <DialogContent className="sm:max-w-162.5 rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8">
            <DialogHeader className="mb-10">
              <div className="h-14 w-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-6 shadow-sm"><UserPlus size={30} /></div>
              <DialogTitle className="text-2xl font-bold tracking-tight">Add Team Member</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-6">
                <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">Find Colleague</Label>
                <div className="relative group">
                   <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground/40 group-focus-within:text-primary transition-colors" />
                   <Input 
                      placeholder="Search by name or email..." 
                      className="pl-9 h-11 rounded-xl bg-muted/10 border-border text-sm"
                      value={userQuery}
                      onChange={e => handleSearch(e.target.value)}
                   />
                </div>
                <div className="rounded-xl border border-border overflow-y-auto max-h-70 bg-muted/5 p-3 space-y-2">
                  {isSearching ? (
                    <div className="flex items-center justify-center py-10 opacity-30"><Loader2 className="animate-spin size-6" /></div>
                  ) : (searchResults.length > 0 ? searchResults : orgMembers).filter(u => !projectMembers.find(m => m.id === u.id)).map(u => (
                    <button key={u.id} onClick={() => { setClearanceMember(u); setClearanceEnvs(['dev']); }} className={`w-full flex items-center gap-4 p-5 rounded-xl border transition-all text-left group ${clearanceMember?.id === u.id ? 'bg-primary/10 border-primary/30' : 'border-transparent hover:bg-primary/4'}`}>
                      <div className="h-10 w-10 rounded-xl bg-background border border-border text-muted-foreground flex items-center justify-center text-sm font-bold group-hover:bg-primary group-hover:text-primary-foreground group-hover:border-primary transition-all">{u.name.charAt(0)}</div>
                      <div className="min-w-0">
                         <div className="text-sm font-bold tracking-tight truncate">{u.name}</div>
                         <div className="text-[10px] text-muted-foreground truncate italic">{u.email}</div>
                      </div>
                    </button>
                  ))}
                  {!isSearching && userQuery.length >= 2 && searchResults.length === 0 && (
                     <div className="py-10 text-center opacity-30 text-xs font-bold uppercase tracking-widest italic">No users found.</div>
                  )}
                </div>
              </div>
              <div className="space-y-6">
                <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">Access Presets</Label>
                <div className="space-y-3">
                  {accessPresets.map(preset => (
                    <button key={preset.id} onClick={() => { setClearancePreset(preset.name); setClearanceEnvs(preset.environments); }} className={`w-full p-5 rounded-xl border transition-all text-left flex flex-col gap-1 group ${clearancePreset === preset.name ? 'bg-blue-500/10 border-blue-500/30' : 'border-border hover:border-blue-500/30'}`}>
                      <div className="font-bold text-xs uppercase tracking-widest">{preset.name}</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {clearanceMember && (
              <div className="mt-8 p-6 rounded-3xl bg-muted/20 border border-border animate-in fade-in slide-in-from-bottom-4 duration-500">
                <div className="flex flex-col md:flex-row gap-8 justify-between">
                  <div className="space-y-4">
                    <Label className="text-sm font-bold uppercase tracking-widest text-muted-foreground/60">Environments</Label>
                    <div className="flex gap-2">
                      {['dev', 'staging', 'prod'].map(cluster => (
                        <button key={cluster} onClick={() => { if (clearanceEnvs.includes(cluster)) setClearanceEnvs(p => p.filter(e => e !== cluster)); else setClearanceEnvs(p => [...p, cluster]); }} className={`px-4 py-2 rounded-xl text-sm font-bold uppercase tracking-widest transition-all ${clearanceEnvs.includes(cluster) ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-muted text-muted-foreground border border-border'}`}>{cluster}</button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-4">
                    <Label className="text-sm font-bold uppercase tracking-widest text-muted-foreground/60">Expiration Date (TTL)</Label>
                    <div className="flex items-center gap-3"><Calendar size={18} className="text-muted-foreground" /><Input type="date" className="h-10 rounded-xl bg-muted/50 border-border font-mono text-xs" value={clearanceTTL} onChange={e => setClearanceTTL(e.target.value)} /></div>
                  </div>
                </div>
              </div>
            )}
          </div>
          <DialogFooter className="p-8 pt-0">
            <Button
              disabled={!clearanceMember || !!operationStatus}
              onClick={async () => {
                await handleAddProjectMember(
                  clearanceMember.id,
                  clearanceEnvs,
                  clearancePreset,
                  clearanceTTL || null,
                );
                setIsAddMemberOpen(false);
              }}
              className="w-full h-12 rounded-lg text-base font-bold transition-all shadow-sm relative overflow-hidden"
            >
              {operationStatus ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="animate-spin size-5" /> 
                  <span>{operationStatus}</span>
                </div>
              ) : (
                "Authorize Member"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* IP Allowlist Dialog */}
      <Dialog open={isIPAllowlistOpen} onOpenChange={setIsIPAllowlistOpen}>
        <DialogContent className="sm:max-w-md rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6">
            <DialogHeader className="mb-6">
              <div className="h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <ShieldCheck size={24} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">
                Add IP to Allowlist
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                Add an IP address or CIDR range to allowlist for this project
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(e) => { e.preventDefault(); handleAddIP(); }} className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest">IP Address *</Label>
                <Input
                  value={newIPForm.ip_address}
                  onChange={(e) => setNewIPForm({ ...newIPForm, ip_address: e.target.value })}
                  placeholder="192.168.1.1"
                  className="rounded-lg h-10 font-mono"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest">CIDR Range (Optional)</Label>
                <Input
                  value={newIPForm.ip_range}
                  onChange={(e) => setNewIPForm({ ...newIPForm, ip_range: e.target.value })}
                  placeholder="192.168.1.0/24"
                  className="rounded-lg h-10 font-mono"
                />
                <p className="text-xs text-muted-foreground">Use CIDR for range (e.g., 192.168.1.0/24)</p>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest">Description</Label>
                <Input
                  value={newIPForm.description}
                  onChange={(e) => setNewIPForm({ ...newIPForm, description: e.target.value })}
                  placeholder="Office IP or CI/CD server"
                  className="rounded-lg h-10"
                />
              </div>
              <DialogFooter className="pt-4">
                <Button type="submit" disabled={addingIP} className="w-full h-10 rounded-lg text-sm font-bold shadow-sm">
                  {addingIP ? <Loader2 className="animate-spin size-4" /> : "Add IP"}
                </Button>
              </DialogFooter>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* Secret Templates Dialog */}
      <Dialog open={isTemplateDialogOpen} onOpenChange={setIsTemplateDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <FileText size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Create Secret Template</DialogTitle>
              <DialogDescription className="text-sm">Define a reusable template for common secret types.</DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCreateTemplate} className="space-y-4">
              <div>
                <Label htmlFor="template-name" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Template Name</Label>
                <Input id="template-name" value={newTemplateForm.name} onChange={e => setNewTemplateForm({ ...newTemplateForm, name: e.target.value })} className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm" required />
              </div>
              <div>
                <Label htmlFor="template-desc" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Description</Label>
                <Input id="template-desc" value={newTemplateForm.description} onChange={e => setNewTemplateForm({ ...newTemplateForm, description: e.target.value })} className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm" />
              </div>
              <Button type="submit" disabled={creatingTemplate} className="w-full h-10 rounded-lg font-bold">
                {creatingTemplate ? <Loader2 className="animate-spin" /> : 'Create Template'}
              </Button>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* Access Reviews Dialog */}
      <Dialog open={isReviewDialogOpen} onOpenChange={setIsReviewDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-6">
            <DialogHeader className="mb-5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <ClipboardCheck size={20} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">Create Access Review</DialogTitle>
              <DialogDescription className="text-sm">Start a periodic access certification campaign.</DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCreateReview} className="space-y-4">
              <div>
                <Label htmlFor="review-name" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Review Name</Label>
                <Input id="review-name" value={newReviewForm.name} onChange={e => setNewReviewForm({ ...newReviewForm, name: e.target.value })} className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm" required />
              </div>
              <div>
                <Label htmlFor="review-type" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Review Type</Label>
                <select id="review-type" value={newReviewForm.reviewType} onChange={e => setNewReviewForm({ ...newReviewForm, reviewType: e.target.value })} className="h-9 rounded-lg bg-muted/30 border-border px-4 text-sm w-full">
                  <option value="quarterly">Quarterly</option>
                  <option value="annual">Annual</option>
                  <option value="ad-hoc">Ad-hoc</option>
                  <option value="onboarding">Onboarding</option>
                  <option value="offboarding">Offboarding</option>
                </select>
              </div>
              <div>
                <Label htmlFor="review-desc" className="text-sm font-bold uppercase tracking-widest text-muted-foreground ml-1">Description</Label>
                <Textarea id="review-desc" value={newReviewForm.description} onChange={e => setNewReviewForm({ ...newReviewForm, description: e.target.value })} className="h-20 rounded-lg bg-muted/30 border-border px-4 text-sm" />
              </div>
              <Button type="submit" disabled={creatingReview} className="w-full h-10 rounded-lg font-bold">
                {creatingReview ? <Loader2 className="animate-spin" /> : 'Create Review'}
              </Button>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* Secret Version History Dialog */}
      <Dialog open={isVersionsOpen} onOpenChange={setIsVersionsOpen}>
        <DialogContent className="sm:max-w-2xl rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8">
            <DialogHeader className="mb-6">
              <div className="h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4 shadow-sm">
                <History size={24} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">
                Version History: {selectedSecretForVersions?.key}
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                View and rollback to previous versions of this secret
              </DialogDescription>
            </DialogHeader>
            {versionsLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : secretVersions.length === 0 ? (
              <div className="text-center py-10 opacity-50">
                <p className="text-sm font-bold uppercase tracking-widest italic">No version history available</p>
              </div>
            ) : (
              <div className="space-y-3 max-h-80 overflow-y-auto">
                {secretVersions.map((version) => (
                  <div key={version.id} className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/5 hover:bg-muted/10 transition-all">
                    <div className="flex items-center gap-4">
                      <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold text-sm">
                        v{version.version_number}
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-bold">
                          {new Date(version.created_at).toLocaleString()}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          by {version.created_by || 'Unknown'}
                        </div>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleRollback(version.version_number)}
                      className="rounded-lg h-8 px-3 text-xs font-bold"
                    >
                      Rollback
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Secret Expiration Dialog */}
      <Dialog open={isExpirationOpen} onOpenChange={setIsExpirationOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8">
            <DialogHeader className="mb-6">
              <div className="h-12 w-12 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center mb-4 shadow-sm">
                <Calendar size={24} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">
                Set Expiration: {selectedSecretForExpiration?.key}
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                Set an expiration date for this secret. Leave empty for no expiration.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSetExpiration} className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground ml-1.5">
                  Expiration Date
                </Label>
                <Input
                  type="datetime-local"
                  className="h-10 rounded-lg bg-muted/10 border-border font-mono text-sm"
                  value={expirationForm.expires_at}
                  onChange={(e) => setExpirationForm({ expires_at: e.target.value })}
                />
              </div>
              <DialogFooter className="pt-4">
                <Button
                  type="submit"
                  disabled={expirationSaving}
                  className="w-full h-10 rounded-lg text-sm font-bold shadow-sm"
                >
                  {expirationSaving ? (
                    <div className="flex items-center gap-2">
                      <Loader2 className="animate-spin size-4" />
                      <span>Saving...</span>
                    </div>
                  ) : (
                    "Set Expiration"
                  )}
                </Button>
              </DialogFooter>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* Secret Access Logs Dialog */}
      <Dialog open={isAccessLogsOpen} onOpenChange={setIsAccessLogsOpen}>
        <DialogContent className="sm:max-w-3xl rounded-2xl p-0 border-border overflow-hidden shadow-xl bg-card">
          <div className="p-8">
            <DialogHeader className="mb-6">
              <div className="h-12 w-12 rounded-xl bg-blue-500/10 text-blue-500 flex items-center justify-center mb-4 shadow-sm">
                <Activity size={24} />
              </div>
              <DialogTitle className="text-xl font-bold tracking-tight">
                Access Logs: {selectedSecretForAccessLogs?.key}
              </DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                Granular audit log showing who accessed this secret and when
              </DialogDescription>
            </DialogHeader>
            {accessLogsLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="animate-spin size-6 text-primary" />
              </div>
            ) : secretAccessLogs.length === 0 ? (
              <div className="text-center py-10 opacity-50">
                <p className="text-sm font-bold uppercase tracking-widest italic">No access logs available</p>
              </div>
            ) : (
              <div className="space-y-3 max-h-96 overflow-y-auto">
                {secretAccessLogs.map((log) => (
                  <div key={log.id} className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/5">
                    <div className="flex items-center gap-4">
                      <div className={`h-10 w-10 rounded-lg flex items-center justify-center font-bold text-sm ${
                        log.accessType === 'read' ? 'bg-amber-500/10 text-amber-500' :
                        log.accessType === 'write' ? 'bg-primary/10 text-primary' :
                        log.accessType === 'delete' ? 'bg-destructive/10 text-destructive' :
                        'bg-blue-500/10 text-blue-500'
                      }`}>
                        {log.accessType === 'read' ? <EyeIcon size={16} /> :
                         log.accessType === 'write' ? <Pencil size={16} /> :
                         log.accessType === 'delete' ? <TrashIcon size={16} /> :
                         <History size={16} />}
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-bold">
                          {log.userName}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {log.accessType?.toUpperCase()} • {new Date(log.createdAt).toLocaleString()}
                        </div>
                        {log.ipAddress && (
                          <div className="text-xs text-muted-foreground font-mono">
                            IP: {log.ipAddress}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
