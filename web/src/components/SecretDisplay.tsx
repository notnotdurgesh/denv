/**
 * SecretDisplay - Secure Secret Display Component
 * 
 * Features:
 * - Masked display by default
 * - Click to reveal (with auto-hide)
 * - Copy to clipboard
 * - Visual feedback for restricted secrets
 */

import { useState, useCallback } from 'react';

interface SecretDisplayProps {
  /** The secret value to display */
  value: string;
  /** Whether the user can view the secret */
  canView: boolean;
  /** Label for the secret (e.g., key name) */
  label?: string;
  /** Whether this is a restricted secret */
  isRestricted?: boolean;
  /** Truncation length for masked display */
  truncateLength?: number;
  /** Auto-hide timeout in milliseconds */
  autoHideMs?: number;
}

export function SecretDisplay({
  value,
  canView,
  label,
  isRestricted = false,
  truncateLength = 4,
  autoHideMs = 30000,
}: SecretDisplayProps) {
  const [isRevealed, setIsRevealed] = useState(false);
  const [copied, setCopied] = useState(false);

  // Auto-hide after timeout
  useState(() => {
    if (isRevealed && autoHideMs > 0) {
      const timer = setTimeout(() => {
        setIsRevealed(false);
      }, autoHideMs);
      return () => clearTimeout(timer);
    }
  });

  const handleReveal = useCallback(() => {
    if (!canView) return;
    setIsRevealed(!isRevealed);
  }, [canView, isRevealed]);

  const handleCopy = useCallback(async () => {
    if (!canView) return;
    
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  }, [value, canView]);

  // Mask the value
  const getMaskedValue = (val: string): string => {
    if (val.length <= truncateLength * 2) {
      return '*'.repeat(val.length);
    }
    return val.slice(0, truncateLength) + '*'.repeat(val.length - truncateLength * 2) + val.slice(-truncateLength);
  };

  // Don't render anything if user can't view
  if (!canView) {
    return (
      <div className="secret-display secret-locked" title="You don't have permission to view this secret">
        <span className="secret-masked">••••••••</span>
        <span className="secret-badge restricted">Restricted</span>
      </div>
    );
  }

  return (
    <div className={`secret-display ${isRevealed ? 'revealed' : 'masked'} ${isRestricted ? 'restricted' : ''}`}>
      {label && <span className="secret-label">{label}:</span>}
      
      <code className="secret-value">
        {isRevealed ? value : getMaskedValue(value)}
      </code>

      <div className="secret-actions">
        <button
          type="button"
          className="secret-btn reveal"
          onClick={handleReveal}
          title={isRevealed ? 'Hide' : 'Reveal'}
        >
          {isRevealed ? '👁️' : '👁️‍🗨️'}
        </button>
        
        <button
          type="button"
          className="secret-btn copy"
          onClick={handleCopy}
          title="Copy to clipboard"
        >
          {copied ? '✓' : '📋'}
        </button>

        {isRestricted && (
          <span className="secret-badge restricted" title="This is a restricted secret">
            🔒
          </span>
        )}
      </div>

      {copied && (
        <span className="copy-feedback">Copied!</span>
      )}
    </div>
  );
}

/**
 * SecretInput - Secure Input for Secrets
 * 
 * Features:
 * - Show/hide toggle
 * - Validation
 * - Strength indicator for passwords/keys
 */

interface SecretInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  name?: string;
  required?: boolean;
  /** Minimum length for validation */
  minLength?: number;
  /** Show strength indicator */
  showStrength?: boolean;
  /** Label for the input */
  label?: string;
}

export function SecretInput({
  value,
  onChange,
  placeholder = 'Enter secret value',
  name,
  required = false,
  minLength,
  showStrength = false,
  label,
}: SecretInputProps) {
  const [isRevealed, setIsRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    onChange(newValue);
    
    // Validate
    if (minLength && newValue.length > 0 && newValue.length < minLength) {
      setError(`Must be at least ${minLength} characters`);
    } else {
      setError(null);
    }
  };

  // Calculate password strength
  const getStrength = (val: string): { score: number; label: string; color: string } => {
    if (!val) return { score: 0, label: '', color: '' };
    
    let score = 0;
    if (val.length >= 8) score++;
    if (val.length >= 12) score++;
    if (/[a-z]/.test(val) && /[A-Z]/.test(val)) score++;
    if (/\d/.test(val)) score++;
    if (/[^a-zA-Z0-9]/.test(val)) score++;

    if (score <= 1) return { score, label: 'Weak', color: 'red' };
    if (score <= 3) return { score, label: 'Medium', color: 'yellow' };
    return { score, label: 'Strong', color: 'green' };
  };

  const strength = showStrength ? getStrength(value) : null;

  return (
    <div className="secret-input-container">
      {label && <label className="secret-input-label">{label}</label>}
      
      <div className="secret-input-wrapper">
        <input
          type={isRevealed ? 'text' : 'password'}
          value={value}
          onChange={handleChange}
          placeholder={placeholder}
          name={name}
          required={required}
          className={`secret-input ${error ? 'error' : ''}`}
          autoComplete="off"
        />
        
        <button
          type="button"
          className="secret-input-toggle"
          onClick={() => setIsRevealed(!isRevealed)}
          title={isRevealed ? 'Hide' : 'Show'}
        >
          {isRevealed ? '🙈' : '👁️'}
        </button>
      </div>

      {error && <span className="secret-input-error">{error}</span>}
      
      {showStrength && strength && strength.score > 0 && (
        <div className="secret-strength">
          <div 
            className="secret-strength-bar"
            style={{ 
              width: `${(strength.score / 5) * 100}%`,
              backgroundColor: strength.color 
            }}
          />
          <span className="secret-strength-label" style={{ color: strength.color }}>
            {strength.label}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * BulkSecretDisplay - Display multiple secrets in a list
 */

interface SecretItem {
  id: string;
  key: string;
  value: string;
  canView: boolean;
  isRestricted?: boolean;
}

interface BulkSecretDisplayProps {
  secrets: SecretItem[];
  onCopy?: (id: string) => void;
}

export function BulkSecretDisplay({ secrets, onCopy: _onCopy }: BulkSecretDisplayProps) {
  return (
    <div className="bulk-secret-display">
      {secrets.map(secret => (
        <SecretDisplay
          key={secret.id}
          value={secret.value}
          canView={secret.canView}
          label={secret.key}
          isRestricted={secret.isRestricted}
        />
      ))}
    </div>
  );
}