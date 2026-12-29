/**
 * Shared Node.js filesystem symlink safety helpers for local acquisition CLI scripts.
 * - Component-by-component physical path resolution matching POSIX symlink(7) semantics.
 * - Resolves intermediate symlinks BEFORE interpreting subsequent ".." segments.
 * - Detects direct/indirect symlink cycles, dangling symlinks, and escapes outside workspaceRoot.
 * - Zero network imports, zero Date.now(), zero Math.random(), zero Firestore.
 */
import { existsSync, lstatSync, realpathSync, readlinkSync } from 'node:fs';
import path from 'node:path';

const MAX_SYMLINK_HOPS = 64;

/**
 * Safely checks whether `targetPath` is a symlink via `lstatSync`.
 * Returns `{ exists: boolean, isSymlink: boolean }`.
 */
function probeEntry(targetPath) {
  try {
    const st = lstatSync(targetPath);
    return { exists: true, isSymlink: st.isSymbolicLink() };
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { exists: false, isSymlink: false };
    }
    throw err;
  }
}

/**
 * Splits a path string into raw path components WITHOUT collapsing "." or "..".
 * Preserves intermediate symlink + ".." order for POSIX-accurate resolution.
 */
function splitRawComponents(rawPath) {
  const parsed = path.parse(rawPath);
  const rest = rawPath.slice(parsed.root.length);
  const parts = rest.split(/[\\/]+/).filter((seg) => seg.length > 0);
  return { root: parsed.root, parts };
}

function joinPhysical(rootPrefix, segments) {
  return segments.length === 0 ? rootPrefix : path.join(rootPrefix, ...segments);
}

function isRelativeEscape(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel.startsWith('..') || path.isAbsolute(rel);
}

/**
 * Canonicalizes an existing path using OS-native realpath (`realpathSync.native`)
 * so Node's JS `realpathSync` cannot lexically collapse `<symlink>/..` sequences.
 */
function nativeRealPath(p) {
  if (typeof realpathSync.native === 'function') {
    return realpathSync.native(p);
  }
  return realpathSync(p);
}

/**
 * Core iterative component-by-component POSIX symlink resolver.
 *
 * When `canonicalRoot` is provided (workspace-containment mode), every resolved symlink
 * target AND every existing/dangling final path is checked against `canonicalRoot`.
 * Relative symlink targets are interpreted strictly against the physical (symlink-free)
 * parent directory (`resolvedSegments`), and absolute symlink targets reset the current
 * prefix to the symlink target's OS root before walking its components in order.
 *
 * Returns:
 * - `{ ok: true, realPath, viaSymlink, exists }`
 * - `{ ok: false, code, message }`
 */
function resolveComponentWise(targetPath, { label, canonicalRoot = null, allowMissing = false }) {
  const absTarget = path.isAbsolute(targetPath)
    ? targetPath
    : path.join(process.cwd(), targetPath);
  const initial = splitRawComponents(absTarget);

  let rootPrefix = initial.root || path.sep;
  let resolvedSegments = [];
  // Each queue item is `{ seg: string, checkBoundaryAfter: number | null }`, where
  // `checkBoundaryAfter` tracks symlink expansion frames for containment checks.
  const queue = initial.parts.map((seg) => ({ seg }));
  // Tracks active symlink-target expansion end markers so workspace containment is checked
  // immediately after each symlink's own target finishes resolving (even if the outer path
  // continues with "../...").
  const frameEnds = [];
  let pendingIndex = 0;

  let viaSymlink = false;
  let hops = 0;
  let hitMissing = false;
  const visitedStates = new Set();

  // Compute an initial canonicalized prefix when checking workspace containment for a path
  // whose very first components are outside workspaceRoot only via unexpanded `..` in input.
  // Note: assertInsideWorkspaceNoSymlinkEscape also checks raw lexical escape up front.
  const recordFrameEnd = (endDepthCount) => {
    frameEnds.push(endDepthCount);
  };

  while (pendingIndex < queue.length || frameEnds.length > 0) {
    // Check any completed symlink-expansion frames whose remaining tokens have all been consumed.
    const remaining = queue.length - pendingIndex;
    while (frameEnds.length > 0 && remaining <= frameEnds[frameEnds.length - 1]) {
      frameEnds.pop();
      if (canonicalRoot) {
        const currentPhysical = joinPhysical(rootPrefix, resolvedSegments);
        if (isRelativeEscape(canonicalRoot, currentPhysical)) {
          return {
            ok: false,
            code: 'SYMLINK_ESCAPE',
            message: `${label} escapes "${canonicalRoot}" via symlink (received "${targetPath}").`,
          };
        }
      }
    }

    if (pendingIndex >= queue.length) {
      break;
    }

    const { seg } = queue[pendingIndex];
    pendingIndex += 1;

    if (seg === '' || seg === '.') {
      continue;
    }

    if (seg === '..') {
      if (resolvedSegments.length > 0) {
        resolvedSegments.pop();
      }
      // If we are NOT inside a symlink frame and we popped strictly outside workspaceRoot
      // from a raw path, containment will also be caught at end / next check.
      continue;
    }

    const candidate = joinPhysical(rootPrefix, [...resolvedSegments, seg]);

    if (hitMissing) {
      // Once a segment is nonexistent, the suffix cannot contain symlinks; just finish
      // walking any `..` segments cleanly and check final containment.
      resolvedSegments.push(seg);
      continue;
    }

    let probe;
    try {
      probe = probeEntry(candidate);
    } catch (err) {
      if (err && err.code === 'ELOOP') {
        return {
          ok: false,
          code: 'SYMLINK_CYCLE',
          message: `${label} contains a symlink cycle (ELOOP) while resolving "${targetPath}".`,
        };
      }
      return {
        ok: false,
        code: 'PATH_RESOLUTION_ERROR',
        message: `${label} could not be inspected ("${targetPath}"): ${err?.message ?? String(err)}`,
      };
    }

    if (!probe.exists) {
      // Segment does not exist (and its parent directory is already completely symlink-free).
      hitMissing = true;
      resolvedSegments.push(seg);
      continue;
    }

    if (probe.isSymlink) {
      viaSymlink = true;
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        return {
          ok: false,
          code: 'SYMLINK_CYCLE',
          message: `${label} exceeded maximum symlink hop limit (${MAX_SYMLINK_HOPS}) while resolving "${targetPath}".`,
        };
      }

      const remainingKey = queue
        .slice(pendingIndex)
        .map((item) => item.seg)
        .join('/');
      const stateKey = `${candidate}\0${remainingKey}`;
      if (visitedStates.has(stateKey)) {
        return {
          ok: false,
          code: 'SYMLINK_CYCLE',
          message: `${label} contains a symlink cycle involving "${candidate}" (from "${targetPath}").`,
        };
      }
      visitedStates.add(stateKey);

      let linkTarget;
      try {
        linkTarget = readlinkSync(candidate);
      } catch (err) {
        return {
          ok: false,
          code: 'PATH_RESOLUTION_ERROR',
          message: `${label} could not read symlink "${candidate}": ${err?.message ?? String(err)}`,
        };
      }

      // Guard workspace containment before expanding if the symlink itself lives outside root.
      if (canonicalRoot) {
        const physicalParent = joinPhysical(rootPrefix, resolvedSegments);
        if (isRelativeEscape(canonicalRoot, physicalParent)) {
          return {
            ok: false,
            code: 'SYMLINK_ESCAPE',
            message: `${label} escapes "${canonicalRoot}" via symlinked ancestor (received "${targetPath}").`,
          };
        }
      }

      const trailingCount = queue.length - pendingIndex;
      const expanded = splitRawComponents(linkTarget);

      if (expanded.root) {
        // Absolute symlink target: reset resolved prefix to OS root of target.
        rootPrefix = expanded.root;
        resolvedSegments = [];
      }
      // Relative symlink target: keep `resolvedSegments` as the physical parent directory
      // of `candidate` (never call path.resolve on unresolved symlink targets!).

      // Splice the symlink target's raw components directly in front of the remaining queue
      // so any subsequent ".." runs AFTER all intermediate symlinks in `linkTarget` resolve.
      const spliceItems = expanded.parts.map((part) => ({ seg: part }));
      queue.splice(pendingIndex, 0, ...spliceItems);

      // Check workspace containment as soon as this symlink's own target finishes resolving,
      // catching cases like `ws/sub -> ../outside/sub` followed by `../secret.csv`.
      if (canonicalRoot) {
        recordFrameEnd(trailingCount);
      }
      continue;
    }

    // Existing non-symlink directory or file: append to physical prefix.
    resolvedSegments.push(seg);
  }

  const finalPath = joinPhysical(rootPrefix, resolvedSegments);

  if (canonicalRoot && isRelativeEscape(canonicalRoot, finalPath)) {
    return {
      ok: false,
      code: viaSymlink ? 'SYMLINK_ESCAPE' : 'PATH_OUTSIDE_WORKSPACE',
      message: viaSymlink
        ? `${label} escapes "${canonicalRoot}" via symlink (received "${targetPath}").`
        : `${label} must reside inside "${canonicalRoot}" (received "${targetPath}").`,
    };
  }

  if (hitMissing) {
    if (allowMissing) {
      return { ok: true, realPath: finalPath, viaSymlink, exists: false };
    }
    return {
      ok: false,
      code: viaSymlink ? 'DANGLING_SYMLINK' : 'PATH_NOT_FOUND',
      message: viaSymlink
        ? `${label} is a dangling symlink pointing to missing target "${finalPath}" (from "${targetPath}").`
        : `${label} does not exist: "${targetPath}".`,
    };
  }

  // Final OS-native sanity check for existing leaf.
  try {
    const nativeResolved = nativeRealPath(finalPath);
    if (canonicalRoot && isRelativeEscape(canonicalRoot, nativeResolved)) {
      return {
        ok: false,
        code: 'SYMLINK_ESCAPE',
        message: `${label} escapes "${canonicalRoot}" via symlink (received "${targetPath}").`,
      };
    }
    const lexicalResolved = path.resolve(targetPath);
    return {
      ok: true,
      realPath: nativeResolved,
      viaSymlink: viaSymlink || nativeResolved !== lexicalResolved,
      exists: true,
    };
  } catch (err) {
    if (err && err.code === 'ELOOP') {
      return {
        ok: false,
        code: 'SYMLINK_CYCLE',
        message: `${label} contains a symlink cycle (ELOOP) while resolving "${targetPath}".`,
      };
    }
    return {
      ok: false,
      code: 'PATH_RESOLUTION_ERROR',
      message: `${label} could not be resolved ("${targetPath}"): ${err?.message ?? String(err)}`,
    };
  }
}

/**
 * Resolves `targetPath` through any symlink chain (including nested symlinks,
 * symlinked ancestor directories, and symlinks followed by "..") in POSIX component
 * order, failing closed with structured errors on:
 * - symlink cycles (`SYMLINK_CYCLE`)
 * - dangling symlinks (`DANGLING_SYMLINK`)
 * - missing paths (`PATH_NOT_FOUND`)
 *
 * @returns {{ ok: true, realPath: string, viaSymlink: boolean } | { ok: false, code: string, message: string }}
 */
export function resolveRealPathFailClosed(targetPath, label = 'Path') {
  const res = resolveComponentWise(targetPath, {
    label,
    canonicalRoot: null,
    allowMissing: false,
  });
  if (!res.ok) {
    return { ok: false, code: /** @type {string} */ (res.code), message: /** @type {string} */ (res.message) };
  }
  return {
    ok: true,
    realPath: /** @type {string} */ (res.realPath),
    viaSymlink: Boolean(res.viaSymlink),
  };
}

/**
 * Ensures `targetPath` resolves strictly inside `workspaceRoot`, protecting against:
 * - lexical `..` traversal
 * - existing symlink escapes (leaf, intermediate `<symlink>/..`, or ancestor directory)
 * - dangling symlinks pointing outside `workspaceRoot`
 * - symlink cycles (`SYMLINK_CYCLE`)
 *
 * @returns {{ ok: true, resolvedTarget: string } | { ok: false, code: string, message: string }}
 */
export function assertInsideWorkspaceNoSymlinkEscape(targetPath, workspaceRoot, label) {
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(targetPath);

  if (isRelativeEscape(resolvedRoot, resolvedTarget)) {
    return {
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
      message: `${label} must reside inside "${resolvedRoot}" (received "${targetPath}").`,
    };
  }

  if (!existsSync(resolvedRoot)) {
    return { ok: true, resolvedTarget };
  }

  let canonicalRoot;
  try {
    canonicalRoot = nativeRealPath(resolvedRoot);
  } catch (err) {
    return {
      ok: false,
      code: 'WORKSPACE_ROOT_ERROR',
      message: `Cannot canonicalize workspace root "${resolvedRoot}": ${err?.message ?? String(err)}`,
    };
  }

  // Pass the un-collapsed path joined against the resolved root (when relative) so we never
  // lexically erase an intermediate symlink followed by ".." before POSIX resolution.
  const inputPath = path.isAbsolute(targetPath)
    ? targetPath
    : path.join(process.cwd(), targetPath);

  const res = resolveComponentWise(inputPath, {
    label,
    canonicalRoot,
    allowMissing: true,
  });
  if (!res.ok) {
    return { ok: false, code: /** @type {string} */ (res.code), message: /** @type {string} */ (res.message) };
  }

  return { ok: true, resolvedTarget };
}
