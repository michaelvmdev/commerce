'use client';

import { useEffect, useState } from 'react';

interface Area {
  readonly code: string;
  readonly name: string;
}

async function areas(path: string): Promise<Area[]> {
  const response = await fetch(`/api/ubigeos/${path}`);
  if (!response.ok) throw new Error('ubigeo');
  return (await response.json()) as Area[];
}

const title = (name: string) =>
  name.toLocaleLowerCase('es-PE').replace(/(^|[\s(-])\p{L}/gu, (letter) => letter.toLocaleUpperCase('es-PE'));

/**
 * Departamento → provincia → distrito (Ubigeo INEI). Llama a `onChange` con el código del distrito
 * (6 dígitos) o null mientras falte elegir.
 */
export function UbigeoPicker({
  value,
  onChange,
  idPrefix = 'ubigeo',
  disabled = false,
}: {
  readonly value?: string | null;
  readonly onChange: (district: string | null, label: string | null) => void;
  readonly idPrefix?: string;
  readonly disabled?: boolean;
}) {
  const [departments, setDepartments] = useState<Area[]>([]);
  const [provinces, setProvinces] = useState<Area[]>([]);
  const [districts, setDistricts] = useState<Area[]>([]);
  const [department, setDepartment] = useState(value?.slice(0, 2) ?? '');
  const [province, setProvince] = useState(value?.slice(0, 4) ?? '');
  const [district, setDistrict] = useState(value ?? '');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    areas('departments').then(setDepartments, () => setFailed(true));
  }, []);
  useEffect(() => {
    setProvinces([]);
    if (department === '') return;
    areas(`departments/${department}/provinces`).then(setProvinces, () => setFailed(true));
  }, [department]);
  useEffect(() => {
    setDistricts([]);
    if (province === '') return;
    areas(`provinces/${province}/districts`).then(setDistricts, () => setFailed(true));
  }, [province]);

  const select = 'h-10 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-50';
  const label = (code: string) => {
    const names = [
      departments.find((item) => item.code === code.slice(0, 2))?.name,
      provinces.find((item) => item.code === code.slice(0, 4))?.name,
      districts.find((item) => item.code === code)?.name,
    ];
    return names.every((name) => name !== undefined)
      ? names
          .map((name) => title(name ?? ''))
          .reverse()
          .join(', ')
      : null;
  };

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {failed && (
        <p className="text-sm text-destructive sm:col-span-3">
          No pudimos cargar los distritos. Recarga la página.
        </p>
      )}
      <label className="text-sm">
        <span className="mb-1 block font-medium">Departamento</span>
        <select
          id={`${idPrefix}-departamento`}
          className={select}
          value={department}
          disabled={disabled}
          onChange={(event) => {
            setDepartment(event.target.value);
            setProvince('');
            setDistrict('');
            onChange(null, null);
          }}
        >
          <option value="">Elige</option>
          {departments.map((item) => (
            <option key={item.code} value={item.code}>
              {title(item.name)}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-medium">Provincia</span>
        <select
          id={`${idPrefix}-provincia`}
          className={select}
          value={province}
          disabled={disabled || provinces.length === 0}
          onChange={(event) => {
            setProvince(event.target.value);
            setDistrict('');
            onChange(null, null);
          }}
        >
          <option value="">Elige</option>
          {provinces.map((item) => (
            <option key={item.code} value={item.code}>
              {title(item.name)}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-medium">Distrito</span>
        <select
          id={`${idPrefix}-distrito`}
          className={select}
          value={district}
          disabled={disabled || districts.length === 0}
          onChange={(event) => {
            setDistrict(event.target.value);
            onChange(event.target.value === '' ? null : event.target.value, label(event.target.value));
          }}
        >
          <option value="">Elige</option>
          {districts.map((item) => (
            <option key={item.code} value={item.code}>
              {title(item.name)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
