import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import {
  Terminal,
  Copy,
  Check,
  Download,
  ExternalLink,
  Key,
  BookOpen,
} from 'lucide-react';

interface CliSetupTabProps {
  project: any;
  projectId: string;
}

export default function CliSetupTab({ project, projectId }: CliSetupTabProps) {
  const { toast } = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('install');

  const projectKey = project?.project_key || project?.projectKey || projectId;

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopied(label);
    toast({
      title: 'Copied!',
      description: `${label} copied to clipboard`,
    });
    setTimeout(() => setCopied(null), 2000);
  };

  const installCommand = 'npm install -g @denv/cli';
  // const initCommand = `denv init${projectKey ? ` --project ${projectKey}` : ''}`;
  const useCommand = `denv use ${projectKey || '<project-key>'}`;
  const pullCommand = 'denv pull --env dev';
  const runCommand = 'denv run --env dev -- npm run dev';

  return (
    <div className="space-y-6">
      {/* Header */}
      <Card className="p-6 rounded-2xl bg-gradient-to-br from-primary/5 via-background to-background border-primary/20">
        <div className="flex items-start gap-4">
          <div className="h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Terminal size={24} />
          </div>
          <div className="flex-1">
            <h3 className="text-xl font-bold tracking-tight mb-1">CLI Setup</h3>
            <p className="text-muted-foreground text-sm">
              Connect your local development environment to DenV using the CLI.
              Access secrets securely in your terminal and CI/CD pipelines.
            </p>
          </div>
        </div>
      </Card>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid w-full grid-cols-3 lg:w-[400px]">
          <TabsTrigger value="install">1. Install</TabsTrigger>
          <TabsTrigger value="connect">2. Connect</TabsTrigger>
          <TabsTrigger value="usage">3. Usage</TabsTrigger>
        </TabsList>

        {/* Install Tab */}
        <TabsContent value="install" className="space-y-6 mt-6">
          <Card className="p-6">
            <h4 className="font-semibold mb-4">Install DenV CLI</h4>
            <p className="text-sm text-muted-foreground mb-4">
              Install the CLI globally using npm, or download a standalone binary for your platform.
            </p>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">npm (Recommended)</Label>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    {installCommand}
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy(installCommand, 'Install command')}
                  >
                    {copied === 'Install command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Standalone Binary</Label>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1">
                    <Download size={16} className="mr-2" />
                    macOS (Apple Silicon)
                  </Button>
                  <Button variant="outline" className="flex-1">
                    <Download size={16} className="mr-2" />
                    macOS (Intel)
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1">
                    <Download size={16} className="mr-2" />
                    Linux (x64)
                  </Button>
                  <Button variant="outline" className="flex-1">
                    <Download size={16} className="mr-2" />
                    Windows (x64)
                  </Button>
                </div>
              </div>
            </div>
          </Card>

          <Card className="p-6">
            <h4 className="font-semibold mb-2">Verify Installation</h4>
            <p className="text-sm text-muted-foreground mb-4">
              After installation, verify the CLI is working:
            </p>
            <div className="flex gap-2">
              <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                denv --version
              </code>
              <Button
                variant="outline"
                size="icon"
                onClick={() => handleCopy('denv --version', 'Version command')}
              >
                {copied === 'Version command' ? <Check size={16} /> : <Copy size={16} />}
              </Button>
            </div>
          </Card>
        </TabsContent>

        {/* Connect Tab */}
        <TabsContent value="connect" className="space-y-6 mt-6">
          <Card className="p-6">
            <h4 className="font-semibold mb-4">Connect to Project</h4>
            <p className="text-sm text-muted-foreground mb-4">
              Link your local directory to this DenV project. This creates a{' '}
              <code>.denv/config.json</code> file in your project root.
            </p>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Option 1: Interactive Setup</Label>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    denv init
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy('denv init', 'Init command')}
                  >
                    {copied === 'Init command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Guided setup with login, organization selection, and project linking.
                </p>
              </div>

              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Option 2: Quick Link (if already logged in)</Label>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    {useCommand}
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy(useCommand, 'Use command')}
                  >
                    {copied === 'Use command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Directly link to this project using the project key.
                </p>
              </div>

              {projectKey && (
                <div className="bg-primary/5 border border-primary/20 rounded-lg p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <Key size={16} className="text-primary" />
                    <span className="font-medium text-sm">Your Project Key</span>
                  </div>
                  <code className="text-sm font-mono bg-background px-2 py-1 rounded">
                    {projectKey}
                  </code>
                </div>
              )}
            </div>
          </Card>

          <Card className="p-6">
            <h4 className="font-semibold mb-4">Authentication</h4>
            <p className="text-sm text-muted-foreground mb-4">
              The CLI uses the same session as the web app. If you&apos;re already logged in to the web dashboard,
              the CLI will use your existing session.
            </p>
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-widest text-muted-foreground">Login Command (if needed)</Label>
              <div className="flex gap-2">
                <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                  denv login
                </code>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => handleCopy('denv login', 'Login command')}
                >
                  {copied === 'Login command' ? <Check size={16} /> : <Copy size={16} />}
                </Button>
              </div>
            </div>
          </Card>
        </TabsContent>

        {/* Usage Tab */}
        <TabsContent value="usage" className="space-y-6 mt-6">
          <Card className="p-6">
            <h4 className="font-semibold mb-4">Common Commands</h4>
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs uppercase tracking-widest text-muted-foreground">Pull Secrets</Label>
                  <Badge variant="outline" className="text-xs">Most Used</Badge>
                </div>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    {pullCommand}
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy(pullCommand, 'Pull command')}
                  >
                    {copied === 'Pull command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Downloads secrets to a local <code>.env</code> file.
                </p>
              </div>

              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Run with Secrets</Label>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    {runCommand}
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy(runCommand, 'Run command')}
                  >
                    {copied === 'Run command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Injects secrets directly into your app without writing to disk.
                </p>
              </div>

              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Push Secrets</Label>
                <div className="flex gap-2">
                  <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                    denv push .env --env dev
                  </code>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => handleCopy('denv push .env --env dev', 'Push command')}
                  >
                    {copied === 'Push command' ? <Check size={16} /> : <Copy size={16} />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Uploads secrets from your <code>.env</code> file to DenV.
                </p>
              </div>
            </div>
          </Card>

          <Card className="p-6">
            <h4 className="font-semibold mb-4">Workspace Diagnostics</h4>
            <p className="text-sm text-muted-foreground mb-4">
              Run diagnostics to check your CLI configuration and connectivity:
            </p>
            <div className="flex gap-2">
              <code className="flex-1 bg-muted p-3 rounded-lg font-mono text-sm flex items-center">
                denv doctor
              </code>
              <Button
                variant="outline"
                size="icon"
                onClick={() => handleCopy('denv doctor', 'Doctor command')}
              >
                {copied === 'Doctor command' ? <Check size={16} /> : <Copy size={16} />}
              </Button>
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Footer Links */}
      <div className="flex flex-wrap gap-4">
        <Button variant="outline" className="flex-1" asChild>
          <a href="/docs" target="_blank" rel="noopener noreferrer">
            <BookOpen size={16} className="mr-2" />
            Documentation
          </a>
        </Button>
        <Button variant="outline" className="flex-1" asChild>
          <a href="https://github.com/durgeshwant/denv" target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} className="mr-2" />
            GitHub
          </a>
        </Button>
      </div>
    </div>
  );
}
