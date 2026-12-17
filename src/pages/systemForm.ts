import { useEffect, useRef } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';

export const useSystemStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
    maxWidth: '28rem',
    margin: '0 auto',
    padding: tokens.spacingHorizontalXL,
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  form: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalL },
  actions: { display: 'flex', gap: tokens.spacingHorizontalM, flexWrap: 'wrap' },
  error: { color: tokens.colorStatusDangerForeground1 },
});

export function useSystemForm(errors: object) {
  const ref = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    const form = ref.current;
    const markSubmit = () => { submitted.current = true; };
    const stopFocus = () => { submitted.current = false; };
    form?.addEventListener('submit', markSubmit);
    form?.addEventListener('input', stopFocus);
    return () => {
      form?.removeEventListener('submit', markSubmit);
      form?.removeEventListener('input', stopFocus);
    };
  }, []);
  useEffect(() => {
    if (submitted.current && Object.values(errors).some(Boolean)) {
      submitted.current = false;
      ref.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
    }
  }, [errors]);
  return ref;
}
