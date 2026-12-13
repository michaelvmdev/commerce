---
name: new-adr
description: Registra una decisión de arquitectura como ADR numerado en docs/adr/ (formato MADR corto, en español). Usar cuando se toma o cambia una decisión técnica relevante (librería, patrón, proveedor, desviación de CLAUDE.md o de docs/domain) o cuando el usuario pida "/new-adr" o "documenta esta decisión".
argument-hint: <título de la decisión>
---

# /new-adr — Architecture Decision Record

Título: `$ARGUMENTS` (si falta, propón uno corto y en imperativo: "Usar SWC para Jest").

## Pasos

1. Lista `docs/adr/` y toma el siguiente número de 4 dígitos (`0001`, `0002`…). Nombre: `docs/adr/NNNN-titulo-en-kebab-case.md`.
2. Antes de redactar, busca si un ADR anterior trata lo mismo: si esta decisión lo reemplaza, márcalo `Reemplazado por NNNN` en el antiguo (es el único cambio permitido a un ADR aceptado).
3. Redacta en **español** con esta plantilla, breve (una página como máximo) y con hechos verificables (versiones, enlaces a docs, mediciones):

```markdown
# NNNN. <Título>

- Estado: propuesto | aceptado | reemplazado por NNNN
- Fecha: AAAA-MM-DD
- Decisores: <usuario> (+ Claude como asistente)

## Contexto
Qué problema o fuerza obliga a decidir. Restricciones (Vercel, Perú/SUNAT, presupuesto, plazo).

## Opciones consideradas
1. Opción A — pros / contras
2. Opción B — pros / contras

## Decisión
Elegimos X porque …

## Consecuencias
- Positivas: …
- Negativas / deuda aceptada: …
- Cuándo revisarla: condición concreta (ej. "cuando typescript-eslint soporte TS 7").
```

4. Si la decisión cambia algo de `CLAUDE.md`, del `CLAUDE.md` de una app o de `docs/domain/`, actualízalo en el mismo cambio y enlaza el ADR.
5. Estado `propuesto` hasta que el usuario lo confirme explícitamente; entonces `aceptado`.
