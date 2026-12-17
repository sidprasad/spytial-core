import { isChoiceRequirement, LayoutNode, LayoutGroup, LayoutConstraint, isLeftConstraint, isTopConstraint, isAlignmentConstraint, isBoundingBoxConstraint, isGroupBoundaryConstraint, TopConstraint, LeftConstraint, AlignmentConstraint, BoundingBoxConstraint, GroupBoundaryConstraint, ImplicitConstraint } from './interfaces';
import { RelativeOrientationConstraint, CyclicOrientationConstraint, AlignConstraint, GroupBySelector } from './layoutspec';
import { getNodeAttributeLines } from './node-attribute-lines';


export type SourceConstraint = RelativeOrientationConstraint | CyclicOrientationConstraint | AlignConstraint | ImplicitConstraint | GroupBySelector;

export interface ErrorMessages {
    conflictingConstraint: string;
    conflictingSourceConstraint: string;
    minimalConflictingConstraints: Map<string, string[]>;
}

/**
 * Represents a constraint validation error with structured data
 * Provides detailed information about constraint conflicts for programmatic handling
 */
export interface ConstraintError  extends Error {
    /** Type of constraint error */
    readonly type: 'group-overlap' | 'positional-conflict' | 'unknown-constraint' | 'hidden-node-conflict' | 'indeterminate';

    /** Human-readable error message */
    readonly message: string;

}

export function isPositionalConstraintError(error: unknown): error is PositionalConstraintError {
    return (error as PositionalConstraintError).type === 'positional-conflict';
}

export function isGroupOverlapError(error: unknown): error is GroupOverlapError {
    return (error as GroupOverlapError).type === 'group-overlap';
}

/** No SAT/UNSAT verdict or certified recovery is available. */
export class IndeterminateValidationError extends Error implements ConstraintError {
    readonly type = 'indeterminate';
    readonly name = 'IndeterminateValidationError';
}

export interface PositionalConstraintError extends ConstraintError {
    type: 'positional-conflict';
    conflictingConstraint: LayoutConstraint;
    conflictingSourceConstraint: SourceConstraint;
    minimalConflictingSet: Map<SourceConstraint, LayoutConstraint[]>;
    /** The scored requirements, before selecting a joint witness. */
    retainedRequirements?: LayoutConstraint[];
    /** Concrete witness used to render the retained requirements. */
    maximalFeasibleSubset?: LayoutConstraint[];
    errorMessages?: ErrorMessages;
}

export interface GroupOverlapError extends ConstraintError {
    type: 'group-overlap';
    group1: LayoutGroup;
    group2: LayoutGroup;
    overlappingNodes: LayoutNode[];
}

/**
 * Error for when a hideAtom directive hides a node that a layout constraint references.
 * The two are mutually unsatisfiable — the atom cannot be both hidden and placed — so the
 * layout is unsat. Reported in a table format similar to IIS conflicts. The accompanying
 * counterfactual layout shows the conflicting atoms despite the hide (dashed outline);
 * see `reintroducedNodeIds` and `InstanceLayout.reintroducedNodes`.
 */
export interface HiddenNodeConflictError extends ConstraintError {
    type: 'hidden-node-conflict';
    /** Map of hidden node ID → the hideAtom selector that hid it */
    hiddenNodes: Map<string, string>;
    /** Map of source constraint → list of pairwise descriptions that conflicted with the hide */
    droppedConstraints: Map<string, string[]>;
    /** Structured error messages for UI rendering (same format as positional errors) */
    errorMessages: ErrorMessages;
    /** Node IDs the counterfactual layout draws despite the hide (dashed outline). */
    reintroducedNodeIds?: string[];
}

export function isHiddenNodeConflictError(error: unknown): error is HiddenNodeConflictError {
    return (error as HiddenNodeConflictError)?.type === 'hidden-node-conflict';
}


// Tooltip text explaining what node IDs are
const ID_TOOLTIP_TEXT = "This is a unique identifier in the graph. Hover over graph nodes to see their IDs.";

/**
 * Escapes HTML special characters to prevent XSS attacks.
 * @param str - String to escape
 * @returns Escaped string safe for HTML insertion
 */
function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * Formats a node label for display in error messages.
 * Prioritizes showing attributes when available, with fallback to label and ID.
 *
 * @param node - The layout node to format
 * @returns Formatted label string, potentially with HTML for tooltips
 */
export function formatNodeLabel(node: LayoutNode): string {
    // Check if node has non-empty attributes with actual values
    const hasAttributes = node.attributes &&
        Object.entries(node.attributes).some(([_, values]) => values && values.length > 0);

    if (hasAttributes) {
        // Show attributes (truncated if needed) instead of ID
        const attributeLines = getNodeAttributeLines(node).sort((a, b) => a.key.localeCompare(b.key));

        // Format: label with key attributes shown
        // For single attribute with single value: "label (key: value)"
        // For multiple or complex: "label (key1: val1, key2: val2, ...)"
        const attributeParts: string[] = [];
        const maxAttributes = 2; // Show at most 2 attributes to avoid clutter
        const maxValueLength = 20; // Truncate long values

        for (const { key, separator, values } of attributeLines.slice(0, maxAttributes)) {
            if (values && values.length > 0) {
                // Take first value, truncate if too long
                let value = values[0];
                if (value.length > maxValueLength) {
                    value = value.substring(0, maxValueLength) + '...';
                }
                // Escape HTML to prevent XSS
                attributeParts.push(`${escapeHtml(key)}${separator}${escapeHtml(value)}`);
            }
        }

        if (attributeLines.length > maxAttributes) {
            attributeParts.push('...');
        }

        if (attributeParts.length > 0) {
            // Escape label to prevent XSS. The id is carried as a non-visible
            // data-node-id attribute so hovering can highlight the diagram node,
            // without showing the bare id as display text.
            return `<span data-node-id="${escapeHtml(node.id)}">${escapeHtml(node.label)} (${attributeParts.join(', ')})</span>`;
        }
    }

    // No attributes present - show label with ID explanation
    // Use HTML title attribute for hover tooltip explaining what the ID is
    // data-node-id lets consumers (e.g. the error modal) highlight the node.
    // Escape all user-provided values to prevent XSS
    if (node.label && node.label !== node.id) {
        // Format: label (id = X) where hovering explains the ID
        return `<span data-node-id="${escapeHtml(node.id)}" title="${ID_TOOLTIP_TEXT}">${escapeHtml(node.label)} (id = ${escapeHtml(node.id)})</span>`;
    }

    // Only ID available (label same as ID or no label)
    return `<span data-node-id="${escapeHtml(node.id)}" title="${ID_TOOLTIP_TEXT}">${escapeHtml(node.id)}</span>`;
}

// TODO:
export function orientationConstraintToString(constraint: LayoutConstraint): string {
    if (isChoiceRequirement(constraint)) {
        switch (constraint.kind) {
            case 'outside-group':
                return `${formatNodeLabel(constraint.node)} must be outside group "${escapeHtml(constraint.group.name)}"`;
            case 'separate-groups':
                return `Groups "${escapeHtml(constraint.groupA.name)}" and "${escapeHtml(constraint.groupB.name)}" must be disjoint`;
            case 'never-group':
                return constraint.empty
                    ? 'Each selected group has a single member, or no node is left outside it, so it always forms a group'
                    : 'At least one selected group must contain a non-member in its bounding box';
            case 'cyclic-comparison': {
                const axis = constraint.dimension === 'x' ? 'horizontal' : 'vertical';
                const pair = `${formatNodeLabel(constraint.first)} and ${formatNodeLabel(constraint.second)}`;
                const cycle = constraint.fragment.map(escapeHtml).join(', ');
                return `The ${axis} comparison of ${pair} must agree with the shared rotation of (${cycle})`;
            }
            case 'alternatives':
                if (!constraint.alternatives.length) return 'There are no admissible alternatives';
                return constraint.alternatives.map(alt => '(' + alt.map(orientationConstraintToString).join(' and ') + ')').join(' or ');
        }
    }
    const nodeLabel = formatNodeLabel;
    // Negated source constraints use "can" instead of "must" —
    // they represent possibilities (alternatives) that couldn't be realized.
    const negated = constraint.sourceConstraint && 'negated' in constraint.sourceConstraint
        && constraint.sourceConstraint.negated;
    const verb = negated ? 'can' : 'must';

    // A never-group rule holds when some other node sits inside the box around
    // the members. Its orderings are the placement that was picked for that, so
    // "can be" would read as a loose option. Say what the placement is for.
    if (constraint.sourceConstraint instanceof GroupBySelector && constraint.sourceConstraint.negated
        && (isTopConstraint(constraint) || isLeftConstraint(constraint) || isAlignmentConstraint(constraint))) {
        const why = 'to keep the selected members from forming a group';
        if (isTopConstraint(constraint)) {
            return `${nodeLabel(constraint.top)} is placed above ${nodeLabel(constraint.bottom)}, ${why}`;
        }
        if (isLeftConstraint(constraint)) {
            return `${nodeLabel(constraint.left)} is placed to the left of ${nodeLabel(constraint.right)}, ${why}`;
        }
        const how = constraint.axis === 'x' ? 'vertically' : 'horizontally';
        return `${nodeLabel(constraint.node1)} is ${how} aligned with ${nodeLabel(constraint.node2)}, ${why}`;
    }

    if (isTopConstraint(constraint)) {
        let tc = constraint as TopConstraint;
        return `${nodeLabel(tc.top)} ${verb} be above ${nodeLabel(tc.bottom)}`;
    }
    else if (isLeftConstraint(constraint)) {
        let lc = constraint as LeftConstraint;
        return `${nodeLabel(lc.left)} ${verb} be to the left of ${nodeLabel(lc.right)}`;
    }
    else if (isAlignmentConstraint(constraint)) {
        let ac = constraint as AlignmentConstraint;
        let axis = ac.axis;
        let node1 = ac.node1;
        let node2 = ac.node2;

        if (axis === 'x') {
            return `${nodeLabel(node1)} ${verb} be vertically aligned with ${nodeLabel(node2)}`;
        }
        else if (axis === 'y') {
            return `${nodeLabel(node1)} ${verb} be horizontally aligned with ${nodeLabel(node2)}`;
        }

        return `${nodeLabel(node1)} ${verb} be aligned with ${nodeLabel(node2)} along the ${axis} axis`;
    }
    else if (isBoundingBoxConstraint(constraint)) {
        let bc = constraint as BoundingBoxConstraint;
        return `${nodeLabel(bc.node)} cannot be in group "${bc.group.name}", and groups must be contiguous rectangles`;
    }
    else if (isGroupBoundaryConstraint(constraint)) {
        let gc = constraint as GroupBoundaryConstraint;
        const sideDescriptions: { [key: string]: string } = {
            'left': 'to the left of',
            'right': 'to the right of',
            'top': 'above',
            'bottom': 'below'
        };
        return `Group "${gc.groupA.name}" ${verb} be ${sideDescriptions[gc.side]} group "${gc.groupB.name}"`;
    }
    return `Unknown constraint type: ${constraint}`;
}


// ─── Validator Interface ────────────────────────────────────────────────────

/**
 * Common interface for all constraint validators.
 * QualitativeConstraintValidator implements it. The interface stays even
 * with one implementation: it is what lets a validator be swapped in
 * without the layout engine knowing which one it has.
 */
export interface IConstraintValidator {
    horizontallyAligned: LayoutNode[][];
    verticallyAligned: LayoutNode[][];
    validateConstraints(): ConstraintError | null;
    validatePositionalConstraints(): PositionalConstraintError | IndeterminateValidationError | null;
    validateGroupConstraints(): GroupOverlapError | null;
    dispose(): void;
}
