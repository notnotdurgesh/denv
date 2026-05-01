import React, { useState, useEffect } from 'react';
import { api } from '../api/client';

interface RotationPolicy {
  id: string;
  secretId?: string;
  secretKey?: string;
  enabled: boolean;
  rotationType: string;
  rotationIntervalDays?: number;
  generationStrategy: string;
  maxVersions: number;
  requireApproval: boolean;
  deleteOldVersions: boolean;
  notifyOnRotation: boolean;
}

interface Secret {
  id: string;
  key: string;
  environment: string;
  rotationCount?: number;
  lastRotatedAt?: string;
  nextScheduledRotation?: string;
  autoRotateEnabled?: boolean;
}

interface SecretRotationPanelProps {
  projectId: string;
}

export const SecretRotationPanel: React.FC<SecretRotationPanelProps> = ({ projectId }) => {
  const [policies, setPolicies] = useState<RotationPolicy[]>([]);
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedSecret, setSelectedSecret] = useState<string | null>(null);
  const [showPolicyModal, setShowPolicyModal] = useState(false);

  const [policyForm, setPolicyForm] = useState({
    enabled: true,
    rotationType: 'automatic',
    rotationIntervalDays: 30,
    generationStrategy: 'random',
    maxVersions: 10,
    requireApproval: false,
    deleteOldVersions: true,
    notifyOnRotation: true,
  });

  useEffect(() => {
    if (projectId) {
      loadData();
    }
  }, [projectId]);

  const loadData = async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const [policiesRes, secretsRes] = await Promise.all([
        api.listRotationPolicies(projectId),
        api.listSecrets(projectId, 'dev', { limit: 1000 }),
      ]);
      setPolicies(policiesRes.policies || []);
      setSecrets(secretsRes.secrets || []);
    } catch (err) {
      console.error('Failed to load rotation data:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleRotateSecret = async (secretId: string) => {
    if (!projectId) return;
    if (!confirm('Are you sure you want to rotate this secret? This will generate a new value.')) {
      return;
    }
    try {
      await api.rotateSecret(projectId, secretId);
      alert('Secret rotated successfully');
      loadData();
    } catch (err: any) {
      alert(`Failed to rotate: ${err.message}`);
    }
  };

  const handleSavePolicy = async () => {
    if (!projectId || !selectedSecret) return;
    try {
      const existingPolicy = policies.find(p => p.secretId === selectedSecret);

      const policyData = {
        secretId: selectedSecret,
        ...policyForm,
      };

      if (existingPolicy) {
        await api.updateRotationPolicy(projectId, existingPolicy.id, policyData);
      } else {
        await api.createRotationPolicy(projectId, policyData);
      }

      alert('Rotation policy saved');
      setShowPolicyModal(false);
      loadData();
    } catch (err: any) {
      alert(`Failed to save policy: ${err.message}`);
    }
  };

  const openPolicyModal = (secret: Secret) => {
    setSelectedSecret(secret.id);
    const existingPolicy = policies.find(p => p.secretId === secret.id);
    
    if (existingPolicy) {
      setPolicyForm({
        enabled: existingPolicy.enabled,
        rotationType: existingPolicy.rotationType,
        rotationIntervalDays: existingPolicy.rotationIntervalDays || 30,
        generationStrategy: existingPolicy.generationStrategy,
        maxVersions: existingPolicy.maxVersions,
        requireApproval: existingPolicy.requireApproval,
        deleteOldVersions: existingPolicy.deleteOldVersions,
        notifyOnRotation: existingPolicy.notifyOnRotation,
      });
    } else {
      setPolicyForm({
        enabled: true,
        rotationType: 'automatic',
        rotationIntervalDays: 30,
        generationStrategy: 'random',
        maxVersions: 10,
        requireApproval: false,
        deleteOldVersions: true,
        notifyOnRotation: true,
      });
    }
    setShowPolicyModal(true);
  };

  const formatDate = (date?: string) => {
    if (!date) return 'Never';
    return new Date(date).toLocaleDateString();
  };

  const isOverdue = (nextRotation?: string) => {
    if (!nextRotation) return false;
    return new Date(nextRotation) < new Date();
  };

  if (loading) {
    return <div className="p-4">Loading rotation settings...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold text-gray-900">Secret Rotation</h2>
        <div className="text-sm text-gray-500">
          {policies.filter(p => p.enabled).length} active policies
        </div>
      </div>

      {/* Secret List */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Secret
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Auto-Rotate
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Last Rotated
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Next Rotation
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {secrets.map(secret => {
              const policy = policies.find(p => p.secretId === secret.id);
              return (
                <tr key={secret.id}>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm font-medium text-gray-900">{secret.key}</div>
                    <div className="text-sm text-gray-500">{secret.environment}</div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span
                      className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                        policy?.enabled
                          ? 'bg-green-100 text-green-800'
                          : 'bg-gray-100 text-gray-800'
                      }`}
                    >
                      {policy?.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    {policy?.enabled && (
                      <div className="text-xs text-gray-500 mt-1">
                        Every {policy.rotationIntervalDays} days
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {formatDate(secret.lastRotatedAt)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm">
                    {secret.nextScheduledRotation ? (
                      <span className={isOverdue(secret.nextScheduledRotation) ? 'text-red-600 font-medium' : 'text-gray-500'}>
                        {formatDate(secret.nextScheduledRotation)}
                        {isOverdue(secret.nextScheduledRotation) && ' (Overdue)'}
                      </span>
                    ) : (
                      <span className="text-gray-400">-</span>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium space-x-2">
                    <button
                      onClick={() => handleRotateSecret(secret.id)}
                      className="text-indigo-600 hover:text-indigo-900"
                    >
                      Rotate Now
                    </button>
                    <button
                      onClick={() => openPolicyModal(secret)}
                      className="text-gray-600 hover:text-gray-900"
                    >
                      Policy
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Policy Modal */}
      {showPolicyModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">
              Rotation Policy
            </h3>

            <div className="space-y-4">
              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="enabled"
                  checked={policyForm.enabled}
                  onChange={e => setPolicyForm({ ...policyForm, enabled: e.target.checked })}
                  className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                />
                <label htmlFor="enabled" className="ml-2 block text-sm text-gray-900">
                  Enable Automatic Rotation
                </label>
              </div>

              {policyForm.enabled && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700">
                      Rotation Interval (days)
                    </label>
                    <input
                      type="number"
                      value={policyForm.rotationIntervalDays}
                      onChange={e => setPolicyForm({ ...policyForm, rotationIntervalDays: parseInt(e.target.value) })}
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700">
                      Generation Strategy
                    </label>
                    <select
                      value={policyForm.generationStrategy}
                      onChange={e => setPolicyForm({ ...policyForm, generationStrategy: e.target.value })}
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm"
                    >
                      <option value="random">Random</option>
                      <option value="lambda">Lambda/Function</option>
                      <option value="webhook">Webhook</option>
                      <option value="manual">Manual Only</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700">
                      Max Versions to Keep
                    </label>
                    <input
                      type="number"
                      value={policyForm.maxVersions}
                      onChange={e => setPolicyForm({ ...policyForm, maxVersions: parseInt(e.target.value) })}
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm"
                    />
                  </div>

                  <div className="flex items-center">
                    <input
                      type="checkbox"
                      id="requireApproval"
                      checked={policyForm.requireApproval}
                      onChange={e => setPolicyForm({ ...policyForm, requireApproval: e.target.checked })}
                      className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                    />
                    <label htmlFor="requireApproval" className="ml-2 block text-sm text-gray-900">
                      Require Approval for Rotation
                    </label>
                  </div>

                  <div className="flex items-center">
                    <input
                      type="checkbox"
                      id="deleteOldVersions"
                      checked={policyForm.deleteOldVersions}
                      onChange={e => setPolicyForm({ ...policyForm, deleteOldVersions: e.target.checked })}
                      className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                    />
                    <label htmlFor="deleteOldVersions" className="ml-2 block text-sm text-gray-900">
                      Auto-delete Old Versions
                    </label>
                  </div>
                </>
              )}
            </div>

            <div className="mt-6 flex justify-end space-x-3">
              <button
                onClick={() => setShowPolicyModal(false)}
                className="px-4 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSavePolicy}
                className="px-4 py-2 bg-indigo-600 text-white rounded-md text-sm font-medium hover:bg-indigo-700"
              >
                Save Policy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SecretRotationPanel;
