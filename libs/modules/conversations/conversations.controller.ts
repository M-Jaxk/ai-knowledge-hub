import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { TenantRole } from '@prisma/client';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ConversationsService } from './conversations.service';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { CreateMessageDto } from './dto/create-message.dto';
import { MessageFeedbackDto } from './dto/message-feedback.dto';
import { ListConversationsDto } from './dto/list-conversations.dto';
import { ListMessagesDto } from './dto/list-messages.dto';
import { SearchConversationsDto } from './dto/search-conversations.dto';
import { UpdateConversationDto } from './dto/update-conversation.dto';

const ALL_TENANT_ROLES = [
  TenantRole.TENANT_ADMIN,
  TenantRole.MANAGER,
  TenantRole.EMPLOYEE,
  TenantRole.VIEWER,
] as const;

@ApiTags('conversations')
@ApiBearerAuth()
@Controller('conversations')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...ALL_TENANT_ROLES)
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Post()
  @ApiCreatedResponse({ description: 'Conversation created' })
  @ApiOperation({ summary: 'Create a conversation for the authenticated user' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateConversationDto,
  ) {
    return this.conversations.create(user, input);
  }

  @Get()
  @ApiOkResponse({
    description: 'Conversations owned by the authenticated user',
  })
  @ApiOperation({ summary: 'List conversations for the authenticated user' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListConversationsDto,
  ) {
    return this.conversations.list(user, query);
  }

  @Get('search')
  @ApiOkResponse({
    description:
      'Matching messages from conversations owned by the authenticated user',
  })
  @ApiOperation({
    summary: 'Search the authenticated user’s conversation history',
  })
  search(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchConversationsDto,
  ) {
    return this.conversations.search(user, query);
  }

  @Get(':id')
  @ApiOkResponse({ description: 'Conversation metadata' })
  @ApiOperation({ summary: 'Retrieve an owned conversation' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.conversations.get(user, id);
  }

  @Patch(':id')
  @ApiOkResponse({ description: 'Conversation updated' })
  @ApiOperation({ summary: 'Rename or archive an owned conversation' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateConversationDto,
  ) {
    return this.conversations.update(user, id, input);
  }

  @Delete(':id')
  @ApiOkResponse({ description: 'Conversation deleted' })
  @ApiOperation({ summary: 'Delete an owned conversation' })
  delete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.conversations.delete(user, id);
  }

  @Get(':id/messages')
  @ApiOkResponse({ description: 'Conversation messages with citations' })
  @ApiOperation({ summary: 'List messages in an owned conversation' })
  listMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListMessagesDto,
  ) {
    return this.conversations.listMessages(user, id, query);
  }

  @Post(':id/messages')
  @ApiCreatedResponse({
    description: 'Assistant answer with validated citations',
  })
  @ApiOperation({ summary: 'Ask a question in a conversation using RAG' })
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreateMessageDto,
  ) {
    return this.conversations.sendMessage(user, id, input);
  }

  @Patch(':id/messages/:messageId/feedback')
  @ApiOkResponse({ description: 'Assistant message feedback saved' })
  @ApiOperation({
    summary: 'Save like or dislike feedback for an assistant response',
  })
  setMessageFeedback(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() input: MessageFeedbackDto,
  ) {
    return this.conversations.setMessageFeedback(user, id, messageId, input);
  }
}
