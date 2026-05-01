import { useState, useEffect } from 'react';
import { useOrg } from '../context/OrgContext';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { useToast } from '@/hooks/use-toast';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Building2,
  Shield,
  Users,
  Link,
  Trash2,
  Loader2,
  AlertTriangle,
  ArrowRightLeft,
} from 'lucide-react';

export default function TeamSettingsPage() {
  const { currentOrg, currentOrgRole, refreshOrgs } = useOrg();
  const { user } = useAuth();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState('general');
  const [loading, setLoading] = useState(false);

  // General settings
  const [orgName, setOrgName] = useState(currentOrg?.name || '');
  const [publicRegistration, setPublicRegistration] = useState(false);
  const [requireMfa, setRequireMfa] = useState(false);
  const [sessionTimeout, setSessionTimeout] = useState('24');

  // Transfer ownership
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [newOwnerId, setNewOwnerId] = useState('');
  const [transferring, setTransferring] = useState(false);

  // Delete org
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const isOwner = currentOrgRole === 'owner';
  const isAdmin = currentOrgRole === 'admin' || isOwner;

  useEffect(() => {
    if (currentOrg) {
      setOrgName(currentOrg.name);
    }
  }, [currentOrg]);

  const handleUpdateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentOrg || !isAdmin) return;
    setLoading(true);
    try {
      await api.updateOrg(currentOrg.id, {
        name: orgName,
        settings: {
          publicRegistration,
          requireMfa,
          sessionTimeout: parseInt(sessionTimeout),
        },
      });
      await refreshOrgs();
      toast({
        title: 'Settings Saved',
        description: 'Organization settings have been updated.',
      });
    } catch (err: any) {
      toast({
        title: 'Error',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };



  const handleTransferOwnership = async () => {
    if (!currentOrg || !isOwner || !newOwnerId) return;
    setTransferring(true);
    try {
      await api.transferOrgOwnership(currentOrg.id, newOwnerId);
      await refreshOrgs();
      setTransferDialogOpen(false);
      toast({
        title: 'Ownership Transferred',
        description: 'Organization ownership has been transferred successfully.',
      });
    } catch (err: any) {
      toast({
        title: 'Error',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setTransferring(false);
    }
  };

  const handleDeleteOrg = async () => {
    if (!currentOrg || !isOwner) return;
    if (deleteConfirmText !== currentOrg.name) {
      toast({
        title: 'Confirmation Required',
        description: `Please type "${currentOrg.name}" to confirm.`,
        variant: 'destructive',
      });
      return;
    }
    setDeleting(true);
    try {
      await api.deleteOrg(currentOrg.id);
      await refreshOrgs();
      toast({
        title: 'Organization Deleted',
        description: 'The organization has been permanently deleted.',
      });
      window.location.href = '/dashboard';
    } catch (err: any) {
      toast({
        title: 'Error',
        description: err.message,
        variant: 'destructive',
      });
      setDeleting(false);
    }
  };

  if (!currentOrg) {
    return (
      <div className="flex flex-col items-center justify-center py-12">
        <Building2 size={48} className="text-muted-foreground mb-4" />
        <h2 className="text-xl font-semibold mb-2">No Organization Selected</h2>
        <p className="text-muted-foreground">Please select an organization from the sidebar.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Team Settings</h1>
          <p className="text-muted-foreground">
            Manage settings for <strong>{currentOrg.name}</strong>
          </p>
        </div>
        <Badge variant={isOwner ? 'default' : isAdmin ? 'secondary' : 'outline'}>
          {currentOrgRole}
        </Badge>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        <TabsList className="grid w-full grid-cols-4 lg:w-[500px]">
          <TabsTrigger value="general" className="gap-2">
            <Building2 size={16} />
            General
          </TabsTrigger>
          <TabsTrigger value="members" className="gap-2">
            <Users size={16} />
            Members
          </TabsTrigger>
          <TabsTrigger value="security" className="gap-2">
            <Shield size={16} />
            Security
          </TabsTrigger>
          <TabsTrigger value="integrations" className="gap-2">
            <Link size={16} />
            Integrations
          </TabsTrigger>
        </TabsList>

        {/* General Tab */}
        <TabsContent value="general" className="space-y-6">
          <Card className="p-6">
            <h3 className="text-lg font-semibold mb-4">Organization Details</h3>
            <form onSubmit={handleUpdateOrg} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="org-name">Organization Name</Label>
                <Input
                  id="org-name"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="Organization name"
                  disabled={!isAdmin}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="org-id">Organization ID</Label>
                <Input id="org-id" value={currentOrg.id} disabled className="bg-muted" />
                <p className="text-xs text-muted-foreground">
                  This unique identifier cannot be changed.
                </p>
              </div>
              {isAdmin && (
                <Button type="submit" disabled={loading || orgName === currentOrg.name}>
                  {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save Changes
                </Button>
              )}
            </form>
          </Card>

          {isOwner && (
            <Card className="p-6 border-destructive/50">
              <h3 className="text-lg font-semibold text-destructive flex items-center gap-2 mb-4">
                <AlertTriangle size={18} />
                Danger Zone
              </h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Transfer Ownership</p>
                    <p className="text-sm text-muted-foreground">
                      Transfer ownership to another organization member
                    </p>
                  </div>
                  <Button variant="outline" onClick={() => setTransferDialogOpen(true)}>
                    <ArrowRightLeft size={16} className="mr-2" />
                    Transfer
                  </Button>
                </div>
                <Separator />
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Delete Organization</p>
                    <p className="text-sm text-muted-foreground">
                      Permanently delete the organization and all its data
                    </p>
                  </div>
                  <Button variant="destructive" onClick={() => setDeleteDialogOpen(true)}>
                    <Trash2 size={16} className="mr-2" />
                    Delete
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </TabsContent>



        {/* Security Tab */}
        <TabsContent value="security" className="space-y-6">
          <Card className="p-6">
            <h3 className="text-lg font-semibold mb-4">Security Policies</h3>
            <div className="space-y-6">
              <div className="flex items-start justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Label htmlFor="public-reg">Public Registration</Label>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Allow anyone to register and join this organization
                  </p>
                </div>
                <Switch
                  id="public-reg"
                  checked={publicRegistration}
                  onCheckedChange={setPublicRegistration}
                  disabled={!isAdmin}
                />
              </div>

              <Separator />

              <div className="flex items-start justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Label htmlFor="require-mfa">Require MFA</Label>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Require all members to enable two-factor authentication
                  </p>
                </div>
                <Switch
                  id="require-mfa"
                  checked={requireMfa}
                  onCheckedChange={setRequireMfa}
                  disabled={!isAdmin}
                />
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="session-timeout">Session Timeout (hours)</Label>
                <Input
                  id="session-timeout"
                  type="number"
                  min="1"
                  max="168"
                  value={sessionTimeout}
                  onChange={(e) => setSessionTimeout(e.target.value)}
                  disabled={!isAdmin}
                  className="w-32"
                />
                <p className="text-sm text-muted-foreground">
                  Automatically log out inactive sessions after this time
                </p>
              </div>

              {isAdmin && (
                <Button onClick={handleUpdateOrg} disabled={loading}>
                  {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save Security Settings
                </Button>
              )}
            </div>
          </Card>
        </TabsContent>

        {/* Integrations Tab */}
        <TabsContent value="integrations" className="space-y-6">
          <Card className="p-6">
            <h3 className="text-lg font-semibold mb-4">Integrations</h3>
            <div className="space-y-4">
              <div className="flex items-center justify-between p-4 border rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-gray-900 flex items-center justify-center text-white font-bold text-sm">
                    GH
                  </div>
                  <div>
                    <p className="font-medium">GitHub</p>
                    <p className="text-sm text-muted-foreground">
                      Link repositories and enable GitHub Actions integration
                    </p>
                  </div>
                </div>
                <Button variant="outline" size="sm">
                  Connect
                </Button>
              </div>

              <div className="flex items-center justify-between p-4 border rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-blue-600 flex items-center justify-center text-white font-bold text-sm">
                    SL
                  </div>
                  <div>
                    <p className="font-medium">Slack</p>
                    <p className="text-sm text-muted-foreground">
                      Receive notifications in your Slack workspace
                    </p>
                  </div>
                </div>
                <Button variant="outline" size="sm">
                  Connect
                </Button>
              </div>

              <div className="flex items-center justify-between p-4 border rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-sm">
                    API
                  </div>
                  <div>
                    <p className="font-medium">API Keys</p>
                    <p className="text-sm text-muted-foreground">
                      Manage API keys for programmatic access
                    </p>
                  </div>
                </div>
                <Button variant="outline" size="sm">
                  Manage
                </Button>
              </div>
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Transfer Ownership Dialog */}
      <Dialog open={transferDialogOpen} onOpenChange={setTransferDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowRightLeft size={18} />
              Transfer Ownership
            </DialogTitle>
            <DialogDescription>
              Transfer ownership of {currentOrg?.name} to another member. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          <div className="py-4 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-owner">New Owner</Label>
              <select
                id="new-owner"
                value={newOwnerId}
                onChange={(e) => setNewOwnerId(e.target.value)}
                className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value="">Select a member</option>
                {/* add in future */}
              </select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setTransferDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleTransferOwnership}
              disabled={transferring || !newOwnerId}
            >
              {transferring && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Transfer Ownership
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Organization Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive flex items-center gap-2">
              <AlertTriangle size={18} />
              Delete Organization
            </DialogTitle>
            <DialogDescription>
              This action cannot be undone. All projects, secrets, and member access will be permanently deleted.
            </DialogDescription>
          </DialogHeader>

          <div className="py-4 space-y-4">
            <div className="bg-destructive/10 border border-destructive/30 p-3 rounded-md text-sm">
              <p className="font-medium text-destructive">Warning:</p>
              <ul className="list-disc list-inside mt-1 space-y-1 text-destructive/80">
                <li>All projects and their secrets will be deleted</li>
                <li>All member access will be revoked</li>
                <li>Audit logs will be purged</li>
                <li>This action is irreversible</li>
              </ul>
            </div>

            <div className="space-y-2">
              <Label htmlFor="confirm-delete-org">
                Type <strong>{currentOrg?.name}</strong> to confirm
              </Label>
              <Input
                id="confirm-delete-org"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder={currentOrg?.name}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteOrg}
              disabled={deleting || deleteConfirmText !== currentOrg?.name}
            >
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Permanently Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
