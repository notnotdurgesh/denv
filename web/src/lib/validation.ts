/**
 * Form Validation Utilities
 * 
 * Provides:
 * - Schema-based validation
 * - Real-time validation feedback
 * - Common validation rules
 */

export interface ValidationRule {
  validate: (value: any) => boolean;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

// Common validation rules
export const rules = {
  required: (message = 'This field is required'): ValidationRule => ({
    validate: (value) => value !== null && value !== undefined && value !== '',
    message,
  }),

  email: (message = 'Invalid email address'): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    },
    message,
  }),

  minLength: (min: number, message?: string): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return value.length >= min;
    },
    message: message || `Must be at least ${min} characters`,
  }),

  maxLength: (max: number, message?: string): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return value.length <= max;
    },
    message: message || `Must be at most ${max} characters`,
  }),

  pattern: (regex: RegExp, message: string): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return regex.test(value);
    },
    message,
  }),

  url: (message = 'Invalid URL'): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    },
    message,
  }),

  uuid: (message = 'Invalid UUID'): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    },
    message,
  }),

  oneOf: (options: any[], message?: string): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return options.includes(value);
    },
    message: message || `Must be one of: ${options.join(', ')}`,
  }),

  match: (_field: string, getValue: () => any, message: string): ValidationRule => ({
    validate: (value) => {
      if (!value) return true;
      return value === getValue();
    },
    message,
  }),
};

// Validate a single field
export function validateField(value: any, rules: ValidationRule[]): string | null {
  for (const rule of rules) {
    if (!rule.validate(value)) {
      return rule.message;
    }
  }
  return null;
}

// Validate an entire form
export function validateForm<T extends Record<string, any>>(
  data: T,
  schema: Record<keyof T, ValidationRule[]>
): ValidationResult {
  const errors: Record<string, string> = {};
  let valid = true;

  for (const field in schema) {
    const fieldRules = schema[field];
    const error = validateField(data[field], fieldRules);
    if (error) {
      errors[field as string] = error;
      valid = false;
    }
  }

  return { valid, errors };
}

// ─────────────────────────────────────────────────────────────────────────────
// Form Hook with Validation
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useCallback, useMemo } from 'react';

interface UseFormOptions<T> {
  initialValues: T;
  validationSchema?: Record<keyof T, ValidationRule[]>;
  onSubmit: (values: T) => Promise<void> | void;
}

interface UseFormReturn<T> {
  values: T;
  errors: Record<keyof T, string>;
  touched: Record<keyof T, boolean>;
  isSubmitting: boolean;
  isValid: boolean;
  handleChange: (field: keyof T) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void;
  handleBlur: (field: keyof T) => () => void;
  handleSubmit: (e: React.FormEvent) => Promise<void>;
  setValue: (field: keyof T, value: any) => void;
  reset: () => void;
}

export function useForm<T extends Record<string, any>>({
  initialValues,
  validationSchema,
  onSubmit,
}: UseFormOptions<T>): UseFormReturn<T> {
  const [values, setValues] = useState<T>(initialValues);
  const [errors, setErrors] = useState<Record<keyof T, string>>({} as Record<keyof T, string>);
  const [touched, setTouched] = useState<Record<keyof T, boolean>>({} as Record<keyof T, boolean>);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleChange = useCallback((field: keyof T) => 
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const value = e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value;
      setValues(prev => ({ ...prev, [field]: value }));
      
      // Validate on change if touched
      if (touched[field] && validationSchema?.[field]) {
        const error = validateField(value, validationSchema[field]);
        setErrors(prev => ({ ...prev, [field]: error || '' }));
      }
    }, 
  [touched, validationSchema]);

  const handleBlur = useCallback((field: keyof T) => 
    () => {
      setTouched(prev => ({ ...prev, [field]: true }));
      
      // Validate on blur
      if (validationSchema?.[field]) {
        const error = validateField(values[field], validationSchema[field]);
        setErrors(prev => ({ ...prev, [field]: error || '' }));
      }
    }, 
  [values, validationSchema]);

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Validate all fields
    if (validationSchema) {
      const result = validateForm(values, validationSchema);
      if (!result.valid) {
        setErrors(result.errors as Record<keyof T, string>);
        // Mark all fields as touched
        const allTouched = {} as Record<keyof T, boolean>;
        for (const key in validationSchema) {
          allTouched[key] = true;
        }
        setTouched(allTouched);
        return;
      }
    }

    setIsSubmitting(true);
    try {
      await onSubmit(values);
    } finally {
      setIsSubmitting(false);
    }
  }, [values, validationSchema, onSubmit]);

  const setValue = useCallback((field: keyof T, value: any) => {
    setValues(prev => ({ ...prev, [field]: value }));
  }, []);

  const reset = useCallback(() => {
    setValues(initialValues);
    setErrors({} as Record<keyof T, string>);
    setTouched({} as Record<keyof T, boolean>);
  }, [initialValues]);

  // Compute isValid
  const isValid = useMemo(() => {
    if (!validationSchema) return true;
    for (const field in validationSchema) {
      const error = validateField(values[field], validationSchema[field]);
      if (error) return false;
    }
    return true;
  }, [values, validationSchema]);

  return {
    values,
    errors,
    touched,
    isSubmitting,
    isValid,
    handleChange,
    handleBlur,
    handleSubmit,
    setValue,
    reset,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pre-built Validation Schemas
// ────────────────────────────────────────────���────────────────────────────────

export const authSchemas = {
  login: {
    email: [rules.required(), rules.email()],
    password: [rules.required(), rules.minLength(8)],
  },
  register: {
    email: [rules.required(), rules.email()],
    name: [rules.required(), rules.minLength(2)],
    password: [rules.required(), rules.minLength(12)],
    confirmPassword: [rules.required()],
  },
};

export const projectSchemas = {
  create: {
    name: [rules.required(), rules.minLength(2), rules.maxLength(100)],
    description: [rules.maxLength(500)],
    githubRepo: [rules.url()],
  },
};

export const secretSchemas = {
  create: {
    key: [rules.required(), rules.pattern(/^[A-Z][A-Z0-9_]*$/, 'Must be uppercase with underscores, starting with letter')],
    value: [rules.required()],
    environment: [rules.required(), rules.oneOf(['dev', 'staging', 'prod'])],
  },
};

export const orgSchemas = {
  create: {
    name: [rules.required(), rules.minLength(2), rules.maxLength(100)],
  },
};